import { z } from 'zod'
import {
  EngineError,
  type EngineContext,
  type RunnerHost,
  type RunOutcome,
  type RunRequest,
  type RunSession,
  type SessionState
} from '../../contracts'

const scriptSchema = z.strictObject({
  outcome: z.enum(['done', 'blocked', 'crash', 'hang', 'unknown', 'usage-limit']),
  resetsAt: z.iso.datetime().optional(),
  resetZone: z.string().optional(),
  cost: z.number().nonnegative().default(0),
  /** The summary of a done run, the question of a blocked one, the reason of any other. */
  message: z.string().optional()
})

const optionsSchema = z.strictObject({
  default: scriptSchema.default({ outcome: 'done', cost: 0 }),
  /** Keyed by ticket number, which is predictable in a fresh database. */
  tickets: z.record(z.string().regex(/^\d+$/), scriptSchema).default({})
})

/** Goes in `EngineConfig.options.fakeRunner`. */
export type FakeRunnerOptions = z.input<typeof optionsSchema>

type FakeRun = {
  session: RunSession
  state: SessionState
  outcome: Promise<RunOutcome>
  /** Ends a hanging run; no effect once the outcome is settled. */
  settle: (outcome: RunOutcome) => void
  cleaned: boolean
}

function readScript(options: unknown, ticketNumber: number): z.output<typeof scriptSchema> {
  const parsed = optionsSchema.safeParse(options ?? {})
  if (!parsed.success) {
    throw new EngineError('invalid', `options.fakeRunner: ${z.prettifyError(parsed.error)}`)
  }
  return parsed.data.tickets[String(ticketNumber)] ?? parsed.data.default
}

function createRun(request: RunRequest, script: z.output<typeof scriptSchema>): FakeRun {
  const { outcome: kind, cost, message = `fake runner: ${kind}` } = script
  // Node 18 has no Promise.withResolvers.
  let resolve: FakeRun['settle'] = () => {}
  const promise = new Promise<RunOutcome>((settle) => {
    resolve = settle
  })
  if (kind === 'usage-limit') {
    resolve({
      kind,
      cost,
      reason: message,
      resetsAt: script.resetsAt ?? null,
      ...(script.resetZone ? { resetZone: script.resetZone } : {})
    })
  } else if (kind === 'done') {
    resolve({ kind, cost, summary: message })
  } else if (kind === 'blocked') {
    resolve({ kind, cost, reason: message, question: script.message })
  } else if (kind !== 'hang') {
    resolve({ kind, cost, reason: message })
  }
  return {
    session: {
      id: `fake-${request.ticket.id}-${request.claimNumber}`,
      ticketId: request.ticket.id,
      workspacePath: null
    },
    state: kind === 'hang' ? 'live' : kind === 'unknown' ? 'cannot-tell' : 'dead',
    outcome: promise,
    settle: resolve,
    cleaned: false
  }
}

/** Plays scripted outcomes; starts no process and calls no model. */
export function createFakeRunner(context: EngineContext): RunnerHost {
  const runs = new Map<string, FakeRun>()
  return {
    async start(request) {
      const script = readScript(context.config.options.fakeRunner, request.ticket.number)
      const run = createRun(request, script)
      runs.set(run.session.id, run)
      return run.session
    },
    async outcome(session) {
      const run = runs.get(session.id)
      if (!run) {
        throw new EngineError('not-found', `fake runner has no session ${session.id}`)
      }
      return run.outcome
    },
    // A session from before a restart is unknown here, which is not proof it died.
    async state(session) {
      return runs.get(session.id)?.state ?? 'cannot-tell'
    },
    async sessions() {
      return [...runs.values()].filter((run) => !run.cleaned).map((run) => run.session)
    },
    async stop(session) {
      const run = runs.get(session.id)
      if (run) {
        run.state = 'dead'
        run.settle({ kind: 'crash', cost: 0, reason: 'fake runner: stopped' })
      }
    },
    async cleanup(session) {
      const run = runs.get(session.id)
      if (run && run.state !== 'live') {
        run.cleaned = true
      }
      return null
    }
  }
}
