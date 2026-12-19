import { runProcess } from '@orca/process-host'
import { z } from 'zod'
import {
  HOST_AGENT_STATUSES,
  type HostAdapter,
  type HostAgent,
  type HostSeat
} from '../bridge/host-contract'

const DEFAULT_TIMEOUT_MS = 20_000
// Why: `agent start` itself waits up to 30s for the agent to become ready.
const START_TIMEOUT_MS = 45_000
const WAIT_GRACE_MS = 5_000
const MAX_OUTPUT_BYTES = 8 * 1024 * 1024
const AGENT_NAME = /^[a-z][a-z0-9_-]{0,31}$/

const statusSchema = z.enum(HOST_AGENT_STATUSES).catch('unknown')

const agentListSchema = z.looseObject({
  result: z.looseObject({
    agents: z.array(
      z.looseObject({
        pane_id: z.string(),
        workspace_id: z.string(),
        agent: z.string().nullish(),
        name: z.string().nullish(),
        cwd: z.string().nullish(),
        foreground_cwd: z.string().nullish(),
        agent_status: statusSchema,
        agent_session: z
          .looseObject({ kind: z.enum(['id', 'path']), value: z.string().min(1) })
          .nullish()
          // An unfamiliar reference must not hide the agent list.
          .catch(null)
      })
    )
  })
})

const workspaceListSchema = z.looseObject({
  result: z.looseObject({
    workspaces: z.array(
      z.looseObject({
        workspace_id: z.string(),
        label: z.string(),
        pane_count: z.number(),
        focused: z.boolean()
      })
    )
  })
})

// Why: `agent wait` answers with either an agent record or the matched event.
const waitSchema = z.looseObject({
  result: z.union([
    z
      .looseObject({ agent: z.looseObject({ agent_status: statusSchema }) })
      .transform((result) => result.agent.agent_status),
    z
      .looseObject({
        event: z.looseObject({ data: z.looseObject({ agent_status: statusSchema }) })
      })
      .transform((result) => result.event.data.agent_status)
  ])
})

const errorSchema = z.looseObject({
  error: z.looseObject({ code: z.string(), message: z.string() })
})

export type HerdrErrorKind = 'invalid-argument' | 'unavailable' | 'timeout' | 'output' | 'failed'

export class HerdrError extends Error {
  constructor(
    readonly kind: HerdrErrorKind,
    message: string,
    /** herdr's own error code, such as `agent_not_found`. */
    readonly code: string | null = null
  ) {
    super(message)
    this.name = 'HerdrError'
  }
}

export type HerdrAdapterOptions = {
  /** Defaults to HERDR_BIN_PATH (set inside herdr panes), then `herdr` on PATH. */
  program?: string
  /** Named herdr session; defaults to the one the environment points at. */
  session?: string
  env?: NodeJS.ProcessEnv
  /** herdr `--kind` used by `start`. */
  agentKind?: string
  timeoutMs?: number
}

function parseOutput<T>(command: string, stdout: string, schema: z.ZodType<T>): T {
  let json: unknown
  try {
    json = JSON.parse(stdout)
  } catch {
    throw new HerdrError('output', `${command} did not print JSON`)
  }
  const parsed = schema.safeParse(json)
  if (!parsed.success) {
    throw new HerdrError('output', `${command}: ${z.prettifyError(parsed.error)}`)
  }
  return parsed.data
}

export function parseHerdrAgents(stdout: string): HostAgent[] {
  return parseOutput('herdr agent list', stdout, agentListSchema).result.agents.map((agent) => ({
    paneId: agent.pane_id,
    seatId: agent.workspace_id,
    name: agent.name ?? null,
    kind: agent.agent ?? null,
    cwd: agent.foreground_cwd ?? agent.cwd ?? null,
    status: agent.agent_status,
    // Why: herdr drops an agent from this list when its process exits.
    alive: true,
    ...(agent.agent_session && {
      session: { kind: agent.agent_session.kind, value: agent.agent_session.value }
    })
  }))
}

export function parseHerdrSeats(stdout: string): HostSeat[] {
  return parseOutput('herdr workspace list', stdout, workspaceListSchema).result.workspaces.map(
    (workspace) => ({
      id: workspace.workspace_id,
      label: workspace.label,
      paneCount: workspace.pane_count,
      focused: workspace.focused
    })
  )
}

/** Named sessions live at `.../sessions/<name>/herdr.sock`; the default session has no name. */
export function herdrSessionFromSocket(socketPath: string | undefined): string | null {
  const parts = socketPath?.split(/[\\/]/) ?? []
  return parts.at(-3) === 'sessions' ? (parts.at(-2) ?? null) : null
}

function requireArgument(label: string, value: string): string {
  // Why: a value such as `--help` must never be read by herdr as an option.
  if (!value || value.startsWith('-')) {
    throw new HerdrError('invalid-argument', `not a ${label}: ${JSON.stringify(value)}`)
  }
  return value
}

export function createHerdrAdapter(options: HerdrAdapterOptions = {}): HostAdapter {
  const env = options.env ?? process.env
  const program = options.program ?? env.HERDR_BIN_PATH ?? 'herdr'
  const agentKind = options.agentKind ?? 'claude'
  const sessionArgs = options.session ? ['--session', options.session] : []

  /** `timeoutMs: null` waits for as long as herdr does. */
  async function run(args: readonly string[], timeoutMs?: number | null): Promise<string> {
    const command = `herdr ${args.slice(0, 2).join(' ')}`
    const result = await runProcess({
      program,
      args: [...sessionArgs, ...args],
      env: options.env,
      timeoutMs: timeoutMs === undefined ? (options.timeoutMs ?? DEFAULT_TIMEOUT_MS) : timeoutMs,
      maxOutputBytes: MAX_OUTPUT_BYTES,
      killOnOutputLimit: true
    }).catch((error: unknown) => {
      throw new HerdrError('unavailable', `${command} could not run: ${String(error)}`)
    })
    if (result.timedOut) {
      throw new HerdrError('timeout', `${command} timed out`)
    }
    if (result.outputTruncated) {
      throw new HerdrError('output', `${command} printed more than the output limit`)
    }
    if (result.code !== 0) {
      throw failure(command, result.code, result.stderr.trim())
    }
    return result.stdout
  }

  function failure(command: string, exit: number | null, stderr: string): HerdrError {
    let json: unknown = null
    try {
      json = JSON.parse(stderr)
    } catch {
      // Usage errors are plain text.
    }
    const parsed = errorSchema.safeParse(json)
    if (!parsed.success) {
      return new HerdrError('failed', stderr || `${command} exited ${exit}`)
    }
    const { code, message } = parsed.data.error
    const kind =
      code === 'timeout' ? 'timeout' : code === 'server_not_running' ? 'unavailable' : 'failed'
    return new HerdrError(kind, message, code)
  }

  const agents = async (): Promise<HostAgent[]> => parseHerdrAgents(await run(['agent', 'list']))
  const seats = async (): Promise<HostSeat[]> => parseHerdrSeats(await run(['workspace', 'list']))

  /** True when the agent is up even though `agent start` gave up waiting for it to sit idle. */
  async function adoptStarted(paneId: string, name: string): Promise<boolean> {
    const listed = parseOutput('herdr agent list', await run(['agent', 'list']), agentListSchema)
      .result.agents
    if (!listed.some((agent) => agent.pane_id === paneId && agent.agent === agentKind)) {
      return false
    }
    await run(['agent', 'rename', paneId, name]).catch(() => {})
    return true
  }

  return {
    kind: 'herdr',
    where: async () => {
      const envSession = env.HERDR_SESSION || herdrSessionFromSocket(env.HERDR_SOCKET_PATH)
      const session = options.session ?? envSession
      // Why: the pane ids in the environment mean nothing in another session.
      const inside = env.HERDR_ENV === '1' && session === envSession
      return {
        kind: 'herdr',
        session,
        seatId: inside ? (env.HERDR_WORKSPACE_ID ?? null) : null,
        paneId: inside ? (env.HERDR_PANE_ID ?? null) : null,
        inside,
        reachable: await seats().then(
          () => true,
          () => false
        )
      }
    },
    agents,
    seats,
    start: async ({ paneId, name, args }) => {
      requireArgument('pane id', paneId)
      if (!AGENT_NAME.test(name)) {
        throw new HerdrError('invalid-argument', `not an agent name: ${JSON.stringify(name)}`)
      }
      try {
        await run(
          ['agent', 'start', name, '--kind', agentKind, '--pane', paneId, '--', ...args],
          START_TIMEOUT_MS
        )
      } catch (error) {
        if (error instanceof HerdrError && error.code === 'agent_not_ready') {
          return 'awaiting-input'
        }
        const timedOut = error instanceof HerdrError && error.kind === 'timeout'
        if (!timedOut || !(await adoptStarted(paneId, name))) {
          throw error
        }
      }
      return 'running'
    },
    interrupt: async (target) => {
      await run(['agent', 'send-keys', requireArgument('target', target), 'esc'])
    },
    tell: async (target, text) => {
      requireArgument('target', target)
      if (!text) {
        throw new HerdrError('invalid-argument', 'the text to send is empty')
      }
      // herdr takes the second positional literally, even when it starts with a dash.
      await run(['agent', 'prompt', target, text])
    },
    wait: async ({ target, until, timeoutMs }) => {
      requireArgument('target', target)
      if (timeoutMs !== undefined && !(Number.isInteger(timeoutMs) && timeoutMs > 0)) {
        throw new HerdrError('invalid-argument', `not a timeout in ms: ${timeoutMs}`)
      }
      const stdout = await run(
        [
          'agent',
          'wait',
          target,
          ...until.flatMap((status) => ['--until', status]),
          ...(timeoutMs === undefined ? [] : ['--timeout', String(timeoutMs)])
        ],
        timeoutMs === undefined ? null : timeoutMs + WAIT_GRACE_MS
      )
      return parseOutput('herdr agent wait', stdout, waitSchema).result
    },
    focus: async (target) => {
      await run(['agent', 'focus', requireArgument('target', target)])
    },
    close: async (paneId) => {
      await run(['pane', 'close', requireArgument('pane id', paneId)])
    }
  }
}
