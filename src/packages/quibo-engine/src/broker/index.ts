import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import {
  EngineError,
  type Actor,
  type BrokerAnswer,
  type BrokerOperation,
  type BrokerRequest,
  type BrokerScope,
  type BrokerService,
  type EngineContext
} from '../contracts'
import { createLocalSocketOrcaTransport } from '../orca-adapter/local-socket-transport'
import { ORCA_RPC_METHODS } from '../orca-adapter/types'
import { githubSlug } from '../reconciler/github'
import { pullRequestBase } from '../runner/orca/deliver-branch'
import { defaultQuiboUserDataPath, type Exec } from '../runner/orca/orca-cli'
import { orcaRunnerOptions } from '../runner/orca/runner-options'
import { createSessionRecords } from '../runner/orca/session-records'
import { toSession } from '../runner/orca/session-view'
import { isSwitchedOn } from './broker-switch'
import { BrokerWaitsError } from './broker-waits-error'
import { brokeredExec } from './brokered-exec'
import { hashSessionToken } from './session-token'
import { unsupportedRunner } from './supported-runner'

export type Broker = BrokerService & {
  /** Throws when the switch cannot be read, so that is never taken for off. */
  isOn: () => Promise<boolean>
  /** Throws a `BrokerWaitsError` while the Quibo app cannot be reached. */
  run: (scope: BrokerScope, operation: BrokerOperation) => Promise<BrokerAnswer>
  /** `exec` itself while the switch is off; else GitHub is only reached through the app. */
  execFor: (exec: Exec, scope: BrokerScope) => Promise<Exec>
  answerAgent: (token: string, operation: unknown) => Promise<BrokerAnswer>
}

/** Sends one id to the Quibo app on this computer. Rejects when nothing answered. */
export type AskApp = (id: string, userDataPath: string) => Promise<unknown>

// A push of a large branch, with every call around it.
const APP_TIMEOUT_MS = 15 * 60_000

const askRunningApp: AskApp = (id, userDataPath) =>
  createLocalSocketOrcaTransport({
    userDataPathForProfile: () => userDataPath,
    timeoutMs: APP_TIMEOUT_MS
  }).call({ profileId: 'local', method: ORCA_RPC_METHODS.runBrokered, params: { id } })

const answerSchema = z.object({
  ok: z.boolean(),
  refused: z.literal(true).optional(),
  output: z.string()
})
const text = z.string().max(65_536)
const title = z.string().trim().min(1).max(300)
/** The whole list of what an agent may ask for. */
const agentOperation = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('push') }),
  z.strictObject({ kind: z.literal('pr-open'), title, body: text }),
  z.strictObject({ kind: z.literal('pr-view') }),
  z.strictObject({ kind: z.literal('pr-edit'), title: title.optional(), body: text.optional() }),
  z.strictObject({ kind: z.literal('pr-comment'), body: text.min(1) }),
  z.strictObject({ kind: z.literal('pr-checks') }),
  z.strictObject({ kind: z.literal('issue-view'), number: z.number().int().positive() })
])

/** Never arguments, output or values. */
function audit({ by, who, repository, operation }: BrokerRequest, outcome: string): void {
  // An address could carry a sign-in.
  const where = repository && (githubSlug(repository) ?? repository)
  const line = { by, who, operation: operation.kind, repository: where, outcome }
  console.log(`[broker] ${JSON.stringify(line)}`)
}

export function createBroker(context: EngineContext, askApp: AskApp = askRunningApp): Broker {
  /** Calls the app has not asked about yet. */
  const open = new Map<string, BrokerRequest>()

  function setup() {
    const { data } = orcaRunnerOptions.partial().safeParse(context.config.options.orcaRunner ?? {})
    const dispatcher = z
      .object({ machineId: z.string() })
      .safeParse(context.config.options.dispatcher)
    const remote = data?.remote ?? 'origin'
    return {
      machineId: dispatcher.data?.machineId ?? null,
      stateDir: data?.stateDir ?? null,
      remote,
      base: pullRequestBase(remote, data?.baseBranch),
      userDataPath:
        data?.userDataPath || process.env.ORCA_USER_DATA_PATH || defaultQuiboUserDataPath()
    }
  }

  const isOn = () => {
    const { userDataPath, machineId } = setup()
    return isSwitchedOn(userDataPath, machineId)
  }

  async function ask(
    by: BrokerRequest['by'],
    scope: BrokerScope,
    operation: BrokerOperation
  ): Promise<BrokerAnswer> {
    const { remote, base, userDataPath } = setup()
    const request = { ...scope, by, remote, base, operation }
    const id = randomUUID()
    open.set(id, request)
    try {
      const answer = answerSchema.parse(await askApp(id, userDataPath))
      audit(request, answer.ok ? 'done' : answer.refused ? 'refused' : 'failed')
      return answer
    } catch {
      audit(request, 'waits')
      throw new BrokerWaitsError()
    } finally {
      open.delete(id)
    }
  }

  function requireComputer(actor: Actor): void {
    if (actor.role === 'cloud-runner' || actor.role === 'viewer' || actor.kind === 'agent') {
      throw new EngineError('forbidden', 'Only Quibo on this computer can do this')
    }
  }

  const run: Broker['run'] = (scope, operation) => ask('engine', scope, operation)

  return {
    isOn,
    run,

    async execFor(exec, scope) {
      return (await isOn())
        ? (program, args, cwd, ...rest) =>
            brokeredExec(exec, (operation) =>
              run({ ...scope, workspacePath: cwd ?? scope.workspacePath }, operation)
            )(program, args, cwd, ...rest)
        : exec
    },

    async status(actor) {
      requireComputer(actor)
      const unsupported = unsupportedRunner(context.config)
      return { enabled: await isOn(), machineId: setup().machineId, unsupported }
    },

    async take(actor, id) {
      requireComputer(actor)
      const request = open.get(id) ?? null
      open.delete(id)
      return request
    },

    async check(actor, nonce) {
      requireComputer(actor)
      const rows = await context.db.query<{ repo: string }>(
        'SELECT repo FROM projects WHERE repo IS NOT NULL'
      )
      const repositories = rows.map(({ repo }) => repo)
      const scope = { who: 'check', repository: null, workspacePath: null, branch: null }
      return run(scope, { kind: 'check', nonce: String(nonce), repositories })
    },

    async answerAgent(token, asked) {
      const { stateDir } = setup()
      const hash = hashSessionToken(token)
      const record = stateDir
        ? (await createSessionRecords(stateDir).all()).find(
            ({ broker }) => broker?.tokenHash === hash
          )
        : undefined
      const over = !record || record.result || record.finished || record.closed || record.cleaned
      if (over || !(await isOn()) || (await context.runner.state(toSession(record))) !== 'live') {
        throw new EngineError('unauthorized', 'This session cannot ask for this')
      }
      const parsed = agentOperation.safeParse(asked)
      if (!parsed.success) {
        throw new EngineError(
          'invalid',
          'Quibo does not do this for an agent. It can push your branch, open, view, edit and comment on its pull request, show its checks, and read an issue.'
        )
      }
      const { workspacePath, branch, broker } = record
      const repository = broker?.repository ?? null
      return ask('agent', { who: record.id, repository, workspacePath, branch }, parsed.data)
    }
  }
}
