import { describe, expect, it, vi } from 'vitest'
import type { ClaudeStreamJsonConnection } from '../../claude-stream-json-connection'
import type { ClaudeNamingGeneration } from '../../conversation-naming/claude-naming-generation'
import type { ClaudeStructuredLaunch } from '../launch/claude-structured-launch-resolution'
import {
  claudeInitializationAuthError,
  createClaudeInitProof
} from './claude-structured-init-proof'
import { claudeSessionInitialization } from './claude-structured-session-publication'
import { readClaudeStartupFacts } from './claude-structured-session-startup'
import { createClaudeStartupOutcome } from './claude-structured-startup-outcome'
import { findInErrorChain } from '../../../provider-process/provider-error-chain'
import { AgentSessionAcquisitionRefusal } from '../../../native-chat/agent-session-wire/providers/structured-agent-session-adapter-errors'
import {
  AgentSessionStartFailure,
  agentSessionStartFailure
} from '../../../native-chat/agent-session-wire/startup/structured-agent-session-start-failure'
import { withObservedProviderExit } from '../../../native-chat/agent-session-wire/startup/structured-agent-session-failure-text'
import { registerStructuredAgentSessionStart } from '../../../native-chat/agent-session-wire/startup/structured-agent-session-start-attempts'
import { StructuredAgentSessionStartFlights } from '../../../native-chat/agent-session-wire/startup/structured-agent-session-start-flight'
import { StructuredAgentSessionStartupAttempts } from '../../../native-chat/agent-session-wire/startup/structured-agent-session-startup-attempt'
import { StructuredAgentSessionAcquireAborts } from '../../../native-chat/agent-session-wire/startup/structured-agent-session-acquire-aborts'
import type { StructuredAgentSessionAttachContext } from '../../../native-chat/agent-session-wire/acquisition/structured-agent-session-attach-context'
import type { AgentSessionAccountHome } from '../../../../shared/agent-session/lifecycle/accounts/agent-session-account-home'

// A freshly launched Claude CLI whose keychain read timed out on a loaded host answers initialize
// with `tokenSource: "none"` for an account that is signed in, which used to fail the send at once.
const NO_LOGIN = { account: { tokenSource: 'none', apiKeySource: 'none' } }
const API_KEY = { account: { tokenSource: 'none', apiKeySource: 'ANTHROPIC_API_KEY' } }

const connection = (initialization: unknown) =>
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: startup reads only these fields of a connection that answered initialize.
  ({
    initializationResult: () => Promise.resolve(initialization),
    closed: false,
    close: vi.fn(async () => true)
  }) as unknown as ClaudeStreamJsonConnection & { close: ReturnType<typeof vi.fn> }

/** What Claude's startup throws for an initialize answer, or null when it started. */
const startVerdict = (initialization: unknown): Promise<unknown> =>
  readClaudeStartupFacts({
    connection: connection(initialization),
    initProof: createClaudeInitProof(),
    sessionId: 'chat',
    providerSessionId: 'provider',
    resumesTranscript: false,
    account: 'managed',
    requestTimeoutMs: undefined,
    emit: () => {}
  }).then(
    () => null,
    (error: unknown) => error
  )

/** Claude's startup verdict for a no-login initialize answer. */
async function noLoginVerdict(): Promise<AgentSessionStartFailure> {
  const verdict = await startVerdict(NO_LOGIN)
  if (!(verdict instanceof AgentSessionStartFailure)) {
    throw new Error('Claude’s startup gave no start verdict for a no-login answer')
  }
  return verdict
}

describe('Claude’s no-login answer', () => {
  it('lets a send’s start run once more, worded as the sign-in failure it reports', async () => {
    const failure = await noLoginVerdict()
    expect(failure.retry).toBe('safe')
    expect(failure.replayOnce).toBe('claude-no-login')
    // Every start that does not run again (a direct attach included) shows the same row as before.
    expect(failure.fact.kind).toBe('notSignedIn')
    expect(failure.fact).toMatchObject({ account: 'managed' })
    expect(agentSessionStartFailure(failure)).toBe(failure)
    // No refusal under the verdict, which would make it final.
    expect(
      findInErrorChain(failure, (cause) =>
        cause instanceof AgentSessionAcquisitionRefusal ? true : undefined
      )
    ).toBeUndefined()
  })

  it('leaves an API key login, and the refusal itself, as they were', async () => {
    expect(await startVerdict(API_KEY)).toBeNull()
    const final = agentSessionStartFailure(claudeInitializationAuthError(NO_LOGIN, 'managed'))
    expect(final.retry).toBe('never')
    expect(final.fact.kind).toBe('notSignedIn')
  })
})

describe('a chat named while it starts', () => {
  /** Claude's startup with the eager initialize a chat's naming starts. */
  const initialize = (opened: ReturnType<typeof connection>) => {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: startup reads only the chat id and the two endings.
    const naming = {
      chat: 'chat',
      initialized: vi.fn(),
      failed: vi.fn()
    } as unknown as ClaudeNamingGeneration & {
      initialized: ReturnType<typeof vi.fn>
      failed: ReturnType<typeof vi.fn>
    }
    const started = claudeSessionInitialization({
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: initialization reads only these launch fields.
      launch: {
        providerSessionId: 'provider',
        resumesTranscript: false,
        account: 'managed',
        claudeConfigDir: '/fixture/claude',
        cwd: '/fixture',
        resumeLeafUuid: null
      } as unknown as ClaudeStructuredLaunch,
      proof: createClaudeInitProof(),
      contextActivity: 0,
      onLateRefusal: () => {},
      startup: createClaudeStartupOutcome(),
      connection: opened,
      emit: () => {},
      naming,
      requestTimeoutMs: undefined
    })
    return {
      naming,
      proof: started.proof,
      facts: started.facts!.catch((error: unknown) => error)
    }
  }

  it('leaves the agent and its naming to the host’s stop when the start may replay', async () => {
    const opened = connection(NO_LOGIN)
    const { naming, proof, facts } = initialize(opened)
    expect(await facts).toBeInstanceOf(AgentSessionStartFailure)
    // The cleanup rejects the proof before it decides whether to close.
    await vi.waitFor(() => expect(() => proof.seen()).toThrow(AgentSessionStartFailure))
    await Promise.resolve()
    expect(opened.close).not.toHaveBeenCalled()
    expect(naming.failed).not.toHaveBeenCalled()
    expect(naming.initialized).not.toHaveBeenCalled()
  })

  it('still closes the agent after any other failed initialize', async () => {
    const opened = connection(null)
    opened.initializationResult = () => Promise.reject(new Error('initialize failed'))
    const { naming, facts } = initialize(opened)
    await facts
    await vi.waitFor(() => expect(opened.close).toHaveBeenCalledTimes(1))
    await vi.waitFor(() => expect(naming.failed).toHaveBeenCalledTimes(1))
  })
})

type Answer = 'none' | 'ready' | 'exited'
const HOME_A: AgentSessionAccountHome = { variable: 'CLAUDE_CONFIG_DIR', path: '/fixture/a' }
const HOME_B: AgentSessionAccountHome = { variable: 'CLAUDE_CONFIG_DIR', path: '/fixture/b' }

/** A chat's start flight, with the real flight, attempt clock and abort registries; each start
 *  publishes a child that answers as scripted, through Claude's own startup verdict. */
function startFlight(options: {
  answers: Answer[]
  send?: boolean
  exitProven?: boolean
  ceilingMs?: number
  /** The account a start would launch under now; also a hook into the replay's admission. */
  currentHome?: () => AgentSessionAccountHome
}) {
  const sessionId = 'chat'
  let clock = 0
  const settleStartFailure = vi.fn(async (_row: { rejection: { kind: string } }) => {})
  const session: Record<string, unknown> = {
    journal: {
      reads: {
        submission: async () => ({ handoverRecorded: true, dispatchState: 'pending' })
      },
      settleStartFailure
    },
    child: null
  }
  const flights = new StructuredAgentSessionStartFlights()
  const attempts = new StructuredAgentSessionStartupAttempts({
    expire: () => {},
    limits: { ceilingMs: options.ceilingMs ?? 60_000 },
    now: () => clock
  })
  const logger = {
    warn: vi.fn<(message: string, fields: Record<string, unknown>) => void>(),
    error: vi.fn()
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the start flight reads only these collaborators.
  const context = {
    runtimeState: {
      startFlights: flights,
      startupAttempts: attempts,
      acquireAborts: new StructuredAgentSessionAcquireAborts()
    },
    sessions: new Map([[sessionId, session]]),
    serialize: <T>(_id: string, task: () => Promise<T>) => task(),
    deps: {
      logger,
      adapter: {},
      store: { getRecord: () => ({ provider: 'claude', lease: { runtimeFence: 1 } }) },
      launchAccountHome: async () => options.currentHome?.() ?? HOME_A
    },
    tasks: { trackAttach: () => {} },
    publishStatus: () => {}
  } as unknown as StructuredAgentSessionAttachContext
  const run = vi.fn(async (_lock: unknown, attemptId: string) => {
    const number = run.mock.calls.length
    const answer = options.answers[number - 1] ?? 'ready'
    const child = { generation: `generation-${number}`, fence: number }
    attempts.published(sessionId, attemptId, child)
    flights.published(sessionId, { ...child, accountHome: HOME_A })
    if (answer === 'ready') {
      attempts.ready(sessionId, child)
      return { ok: true as const }
    }
    const failure =
      answer === 'none'
        ? await noLoginVerdict()
        : new AgentSessionStartFailure(withObservedProviderExit(new Error('exited')), 'safe')
    // The host stopped this child and saw its root gone, unless the test says otherwise.
    session.lastEndedChild = options.exitProven === false ? undefined : { ...child, rootGone: true }
    attempts.failed(sessionId, child, failure)
    return { ok: true as const }
  })
  const outcome = registerStructuredAgentSessionStart(
    context,
    sessionId,
    options.send === false ? undefined : 'message-1',
    run
  )
  const replayLogs = () =>
    logger.warn.mock.calls
      .map(([, fields]) => fields)
      .filter((fields) => fields.scope === 'start-replay')
  return {
    outcome,
    run,
    settleStartFailure,
    replayLogs,
    stop: () => flights.get(sessionId)?.abort(),
    advance: (ms: number) => (clock += ms)
  }
}

const rows = (flight: ReturnType<typeof startFlight>) =>
  flight.settleStartFailure.mock.calls.map(([row]) => row.rejection.kind)

describe('a send’s start after Claude’s no-login answer', () => {
  it('sends once the one replay starts, with no failure row', async () => {
    const flight = startFlight({ answers: ['none', 'ready'] })
    expect(await flight.outcome).toEqual({ ok: true })
    expect(flight.run).toHaveBeenCalledTimes(2)
    expect(rows(flight)).toEqual([])
    expect(flight.replayLogs()).toEqual([
      expect.objectContaining({ replay: 'claude-no-login', decision: 'replay' }),
      expect.objectContaining({ replay: 'claude-no-login', outcome: 'ready' })
    ])
  })

  it('says it is not signed in once when the replay answers the same, with no loop', async () => {
    const flight = startFlight({ answers: ['none', 'none', 'none'] })
    const outcome = await flight.outcome
    expect(outcome).toMatchObject({ ok: false, failure: { kind: 'notSignedIn' }, retry: false })
    expect(flight.run).toHaveBeenCalledTimes(2)
    await vi.waitFor(() => expect(rows(flight)).toEqual(['notSignedIn']))
    expect(flight.replayLogs().map((log) => log.decision ?? log.outcome)).toEqual([
      'replay',
      'sameAnswer',
      'spent'
    ])
  })

  it('spends its allowance before the attempt cap would end it', async () => {
    const flight = startFlight({ answers: ['exited', 'exited', 'exited', 'exited', 'none'] })
    expect(await flight.outcome).toMatchObject({ ok: false, failure: { kind: 'notSignedIn' } })
    expect(flight.run).toHaveBeenCalledTimes(5)
    await vi.waitFor(() => expect(rows(flight)).toEqual(['notSignedIn']))
    expect(flight.replayLogs().map((log) => log.decision)).toEqual(['lastAttempt'])
  })

  it.each([
    ['a start no send asked for', { send: false }, 'notSendStart'],
    ['an agent whose exit was not proven', { exitProven: false }, 'exitUnproven'],
    ['another account selected since', { currentHome: () => HOME_B }, 'accountChanged']
  ] as const)('does not replay for %s, and says it is not signed in', async (_name, extra, why) => {
    const flight = startFlight({ answers: ['none', 'ready'], ...extra })
    expect(await flight.outcome).toMatchObject({ ok: false, failure: { kind: 'notSignedIn' } })
    expect(flight.run).toHaveBeenCalledTimes(1)
    await vi.waitFor(() => expect(rows(flight)).toEqual(['notSignedIn']))
    expect(flight.replayLogs().map((log) => log.decision)).toEqual([why])
  })

  it('does not replay past the start’s ceiling, and says it is not signed in', async () => {
    let flight: ReturnType<typeof startFlight> | undefined
    flight = startFlight({
      answers: ['none', 'ready'],
      ceilingMs: 1_000,
      // The ceiling passes while the replay waits its turn.
      currentHome: () => {
        flight?.advance(5_000)
        return HOME_A
      }
    })
    expect(await flight.outcome).toMatchObject({ ok: false, failure: { kind: 'notSignedIn' } })
    expect(flight.run).toHaveBeenCalledTimes(1)
    await vi.waitFor(() => expect(rows(flight!)).toEqual(['notSignedIn']))
    expect(flight.replayLogs().map((log) => log.decision)).toEqual(['replay', 'pastCeiling'])
  })

  it('ends cleanly when Stop lands while the replay waits', async () => {
    let flight: ReturnType<typeof startFlight> | undefined
    flight = startFlight({
      answers: ['none', 'ready'],
      // Once the admission's own work drains, the start waits out its backoff.
      currentHome: () => {
        setImmediate(() => flight?.stop())
        return HOME_A
      }
    })
    expect(await flight.outcome).toMatchObject({ ok: false, aborted: true })
    expect(flight.run).toHaveBeenCalledTimes(1)
    await vi.waitFor(() =>
      expect(flight!.replayLogs().map((log) => log.decision ?? log.outcome)).toEqual([
        'replay',
        'stopped'
      ])
    )
    expect(rows(flight)).toEqual([])
  })

  it('logs closed names only', async () => {
    const flight = startFlight({ answers: ['none', 'none'] })
    await flight.outcome
    for (const log of flight.replayLogs()) {
      expect(Object.keys(log).sort()).toEqual(
        expect.arrayContaining(['replay', 'scope', 'sessionId'])
      )
      expect(
        Object.keys(log).every((key) => /^(scope|sessionId|replay|decision|outcome)$/.test(key))
      ).toBe(true)
      expect(JSON.stringify(log)).not.toMatch(/fixture|token|keychain|credential/i)
    }
  })
})
