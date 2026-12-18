import { afterEach, describe, expect, it, vi } from 'vitest'
import { agentSessionFailureFact } from '../../../../shared/agent-session/failures/agent-session-failure'
import type { AgentSessionAccountHome } from '../../../../shared/agent-session/lifecycle/accounts/agent-session-account-home'
import { StructuredAgentSessionStartupAttempts } from './structured-agent-session-startup-attempt'
import { StructuredAgentSessionStartFlights } from './structured-agent-session-start-flight'
import { StructuredAgentSessionAcquireAborts } from './structured-agent-session-acquire-aborts'
import { registerStructuredAgentSessionStart } from './structured-agent-session-start-attempts'
import { AgentSessionStartFailure } from './structured-agent-session-start-failure'
import { structuredAgentSessionStartRetryDelayMs } from './structured-agent-session-start-retry-delay'
import type { StructuredAgentSessionAttachContext } from '../acquisition/structured-agent-session-attach-context'

type Answer = 'ready' | 'transient' | 'permanent'

const HOME: AgentSessionAccountHome = { variable: 'GEMINI_HOME', path: '/fixture/home' }
const delayMs = (attempt: number, random?: number): number =>
  random === undefined
    ? structuredAgentSessionStartRetryDelayMs('bounded-jitter', attempt)
    : structuredAgentSessionStartRetryDelayMs('bounded-jitter', attempt, () => random)

function startHost(
  configs: readonly {
    sessionId: string
    answers: Answer[]
    onAttempt?: (attempt: number) => void
  }[],
  options: { exitProven?: boolean } = {}
) {
  let clock = 0
  const flights = new StructuredAgentSessionStartFlights()
  const attempts = new StructuredAgentSessionStartupAttempts({
    expire: () => {},
    limits: { ceilingMs: 60_000 },
    now: () => clock
  })
  const sessions = new Map<string, Record<string, unknown>>()
  const rowsBySession = new Map<string, string[]>()
  for (const config of configs) {
    const rows: string[] = []
    rowsBySession.set(config.sessionId, rows)
    sessions.set(config.sessionId, {
      journal: {
        reads: {
          submission: async () => ({ handoverRecorded: true, dispatchState: 'pending' })
        },
        settleStartFailure: vi.fn(async (row: { rejection: { kind: string } }) => {
          rows.push(row.rejection.kind)
        })
      },
      child: null
    })
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the start flight reads only these collaborators.
  const context = {
    runtimeState: {
      startFlights: flights,
      startupAttempts: attempts,
      acquireAborts: new StructuredAgentSessionAcquireAborts()
    },
    sessions,
    serialize: <T>(_id: string, task: () => Promise<T>) => task(),
    deps: {
      logger: { warn: vi.fn(), error: vi.fn() },
      adapter: {},
      store: { getRecord: () => ({ provider: 'antigravity', lease: { runtimeFence: 1 } }) },
      launchAccountHome: async () => HOME
    },
    tasks: { trackAttach: () => {} },
    publishStatus: () => {}
  } as unknown as StructuredAgentSessionAttachContext
  const starts = configs.map((config) => {
    const rows = rowsBySession.get(config.sessionId)!
    const run = vi.fn(async (_lock: unknown, attemptId: string) => {
      const number = run.mock.calls.length
      const answer = config.answers[number - 1] ?? 'ready'
      const child = { generation: `generation-${number}`, fence: number }
      attempts.published(config.sessionId, attemptId, child)
      flights.published(config.sessionId, { ...child, accountHome: HOME })
      if (answer === 'ready') {
        attempts.ready(config.sessionId, child)
        return { ok: true as const }
      }
      const failure =
        answer === 'transient'
          ? new AgentSessionStartFailure(
              new Error('antigravity listed no models'),
              'safe',
              agentSessionFailureFact('startFailed'),
              undefined,
              'bounded-jitter'
            )
          : new AgentSessionStartFailure(
              new Error('antigravity listed no models'),
              'never',
              agentSessionFailureFact('startFailed')
            )
      // The host stopped the failed child and saw its root gone, unless the test says otherwise.
      sessions.get(config.sessionId)!.lastEndedChild =
        options.exitProven === false ? undefined : { ...child, rootGone: true }
      attempts.failed(config.sessionId, child, failure)
      config.onAttempt?.(number)
      return { ok: true as const }
    })
    const outcome = registerStructuredAgentSessionStart(context, config.sessionId, 'message-1', run)
    return {
      outcome,
      run,
      rows,
      stop: () => flights.get(config.sessionId)?.abort()
    }
  })
  return starts
}

afterEach(() => {
  vi.restoreAllMocks()
})

describe('Antigravity empty-model-list start retries', () => {
  it('retries a transient verdict with a fresh attempt and starts once it answers ready', async () => {
    const [chat] = startHost([{ sessionId: 'chat', answers: ['transient', 'ready'] }])
    expect(await chat!.outcome).toEqual({ ok: true })
    expect(chat!.run).toHaveBeenCalledTimes(2)
    expect(chat!.rows).toEqual([])
  })

  it('stops at five attempts with the original startFailed verdict when the failure persists', async () => {
    vi.spyOn(Math, 'random').mockReturnValue(0.5)
    const [chat] = startHost([
      {
        sessionId: 'chat',
        answers: ['transient', 'transient', 'transient', 'transient', 'transient']
      }
    ])
    const outcome = await chat!.outcome
    expect(chat!.run).toHaveBeenCalledTimes(5)
    expect(outcome).toMatchObject({ ok: false, failure: { kind: 'startFailed' }, retry: true })
    await vi.waitFor(() => expect(chat!.rows).toEqual(['startFailed']))
  })

  it('stops a pending retry backoff when the user cancels the start', async () => {
    let stop: (() => void) | undefined
    const [chat] = startHost([
      {
        sessionId: 'chat',
        answers: ['transient', 'ready'],
        onAttempt: () => setTimeout(() => stop?.(), 0)
      }
    ])
    stop = chat!.stop
    const outcome = await chat!.outcome
    expect(outcome).toMatchObject({ ok: false, aborted: true })
    expect(chat!.run).toHaveBeenCalledTimes(1)
    expect(chat!.rows).toEqual([])
  })

  it('keeps concurrent chats’ retries and outcomes isolated', async () => {
    const starts = startHost([
      { sessionId: 'chat-a', answers: ['transient', 'ready'] },
      { sessionId: 'chat-b', answers: ['ready'] }
    ])
    const [outcomeA, outcomeB] = await Promise.all(starts.map((start) => start.outcome))
    expect(outcomeA).toEqual({ ok: true })
    expect(outcomeB).toEqual({ ok: true })
    expect(starts[0]!.run).toHaveBeenCalledTimes(2)
    expect(starts[1]!.run).toHaveBeenCalledTimes(1)
    expect(starts[0]!.rows).toEqual([])
    expect(starts[1]!.rows).toEqual([])
  })

  it('does not retry a final empty-model-list verdict or one whose child exit is unproven', async () => {
    const [final] = startHost([{ sessionId: 'final', answers: ['permanent', 'ready'] }])
    expect(await final!.outcome).toMatchObject({ ok: false, retry: false })
    expect(final!.run).toHaveBeenCalledTimes(1)

    const [unproven] = startHost([{ sessionId: 'unproven', answers: ['transient', 'ready'] }], {
      exitProven: false
    })
    expect(await unproven!.outcome).toMatchObject({ ok: false })
    expect(unproven!.outcome).not.toMatchObject({ retry: true })
    expect(unproven!.run).toHaveBeenCalledTimes(1)
  })
})

describe('start retry delay', () => {
  it('keeps the original 100ms·2ⁿ schedule for every other verdict', () => {
    expect(
      [0, 1, 2, 3].map((attempt) => structuredAgentSessionStartRetryDelayMs(undefined, attempt))
    ).toEqual([100, 200, 400, 800])
  })

  it('bounds bounded-jitter backoff around its base and caps the last base', () => {
    expect([0, 1, 2, 3, 4].map((attempt) => delayMs(attempt, 0))).toEqual([
      150, 375, 750, 1500, 1500
    ])
    expect([0, 1, 2, 3, 4].map((attempt) => delayMs(attempt, 1))).toEqual([
      250, 625, 1250, 2500, 2500
    ])
    expect(delayMs(0, 0.5)).toBe(200)
  })
})
