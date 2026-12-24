import { describe, expect, it, vi } from 'vitest'
import { ANTIGRAVITY_LOST_MODELS_MESSAGE } from '../../acp-dialects/antigravity-executor-error'
import type { AgentSessionAccountHome } from '../../../../shared/agent-session/lifecycle/accounts/agent-session-account-home'
import { ANTIGRAVITY_LAUNCH_SPEC } from '../../../antigravity/antigravity-acp-launch-spec'
import type { StructuredAgentSessionAttachContext } from '../../../native-chat/agent-session-wire/acquisition/structured-agent-session-attach-context'
import { StructuredAgentSessionAcquireAborts } from '../../../native-chat/agent-session-wire/startup/structured-agent-session-acquire-aborts'
import { registerStructuredAgentSessionStart } from '../../../native-chat/agent-session-wire/startup/structured-agent-session-start-attempts'
import { AgentSessionStartFailure } from '../../../native-chat/agent-session-wire/startup/structured-agent-session-start-failure'
import { StructuredAgentSessionStartFlights } from '../../../native-chat/agent-session-wire/startup/structured-agent-session-start-flight'
import { StructuredAgentSessionStartupAttempts } from '../../../native-chat/agent-session-wire/startup/structured-agent-session-startup-attempt'
import {
  ACP_EMPTY_MODEL_LIST_REPLAY,
  assertAcpOpenModelList
} from '../../options/acp-resume-cursor-sync'

const GROUP_SESSION_ID = 'bot-group-member-room1-bot1'
const EMPTY_OPTIONS = { read: () => ({ models: [], current: {} }) }

function emptyModelFailure(sessionId: string): AgentSessionStartFailure {
  try {
    assertAcpOpenModelList(ANTIGRAVITY_LAUNCH_SPEC, false, EMPTY_OPTIONS, sessionId)
  } catch (error) {
    if (error instanceof AgentSessionStartFailure) {
      return error
    }
    throw error
  }
  throw new Error('expected assertAcpOpenModelList to throw')
}

function startFlight(options: {
  sessionId: string
  answers: readonly ('empty-models' | 'ready')[]
  send?: boolean
}) {
  const { sessionId } = options
  const settleStartFailure = vi.fn<(row: { rejection: { kind: string } }) => Promise<void>>(
    async () => {}
  )
  const session: {
    journal: {
      reads: {
        submission: () => Promise<{ handoverRecorded: boolean; dispatchState: string }>
        hasRecordedItem: () => Promise<boolean>
      }
      settleStartFailure: typeof settleStartFailure
    }
    lastEndedChild?: { generation: string; fence: number; rootGone: true }
  } = {
    journal: {
      reads: {
        submission: async () => ({ handoverRecorded: true, dispatchState: 'pending' }),
        hasRecordedItem: async () => false
      },
      settleStartFailure
    }
  }
  const flights = new StructuredAgentSessionStartFlights()
  const attempts = new StructuredAgentSessionStartupAttempts({
    expire: () => {},
    limits: { ceilingMs: 60_000 },
    now: () => 0
  })
  const logger = {
    warn: vi.fn<(message: string, fields: Record<string, unknown>) => void>(),
    error: vi.fn()
  }
  const home: AgentSessionAccountHome = { variable: 'GEMINI_HOME', path: '/tmp/agy-home' }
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
      store: { getRecord: () => ({ provider: 'antigravity', lease: { runtimeFence: 1 } }) },
      launchAccountHome: async () => home
    },
    tasks: { trackAttach: () => {} },
    publishStatus: () => {}
  } as unknown as StructuredAgentSessionAttachContext

  const run = vi.fn(async (_lock: unknown, attemptId: string) => {
    const number = run.mock.calls.length
    const answer = options.answers[number - 1] ?? 'ready'
    const child = { generation: `generation-${number}`, fence: number }
    attempts.published(sessionId, attemptId, child)
    flights.published(sessionId, { ...child, accountHome: home })
    if (answer === 'ready') {
      attempts.ready(sessionId, child)
      return { ok: true as const }
    }
    const failure = emptyModelFailure(sessionId)
    session.lastEndedChild = { ...child, rootGone: true }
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
      .map((fields) => fields.decision ?? fields.outcome)
  const recordedKinds = () => settleStartFailure.mock.calls.map(([row]) => row.rejection.kind)
  return { outcome, run, replayLogs, recordedKinds }
}

describe('assertAcpOpenModelList replay policy', () => {
  it('marks empty model list retryable once only for bot group member sessions', () => {
    const groupFailure = emptyModelFailure(GROUP_SESSION_ID)
    expect(groupFailure.retry).toBe('safe')
    expect(groupFailure.replayOnce).toBe(ACP_EMPTY_MODEL_LIST_REPLAY)
    expect(groupFailure.fact).toEqual({
      kind: 'startFailed',
      detail: { text: ANTIGRAVITY_LOST_MODELS_MESSAGE, audience: 'person' }
    })

    const directFailure = emptyModelFailure('chat-1')
    expect(directFailure.retry).toBe('never')
    expect(directFailure.replayOnce).toBeUndefined()
    expect(directFailure.fact).toEqual({
      kind: 'startFailed',
      detail: { text: ANTIGRAVITY_LOST_MODELS_MESSAGE, audience: 'person' }
    })
  })

  it('retries once with a fresh process for a bot group member send and succeeds with no failure row', async () => {
    const flight = startFlight({
      sessionId: GROUP_SESSION_ID,
      answers: ['empty-models', 'ready']
    })
    expect(await flight.outcome).toEqual({ ok: true })
    expect(flight.run).toHaveBeenCalledTimes(2)
    expect(flight.recordedKinds()).toEqual([])
    expect(flight.replayLogs()).toEqual(['replay', 'ready'])
  })

  it('fails closed after one replay when both bot group processes list no models', async () => {
    const flight = startFlight({
      sessionId: GROUP_SESSION_ID,
      answers: ['empty-models', 'empty-models', 'ready']
    })
    expect(await flight.outcome).toMatchObject({
      ok: false,
      failure: {
        kind: 'startFailed',
        detail: { text: ANTIGRAVITY_LOST_MODELS_MESSAGE, audience: 'person' }
      },
      retry: false
    })
    expect(flight.run).toHaveBeenCalledTimes(2)
    await vi.waitFor(() => expect(flight.recordedKinds()).toEqual(['startFailed']))
    expect(flight.replayLogs()).toEqual(['replay', 'sameAnswer', 'spent'])
  })

  it('does not replay non-send opens or one-to-one chats', async () => {
    const nonSend = startFlight({
      sessionId: GROUP_SESSION_ID,
      answers: ['empty-models', 'ready'],
      send: false
    })
    expect(await nonSend.outcome).toMatchObject({ ok: false, retry: false })
    expect(nonSend.run).toHaveBeenCalledTimes(1)
    expect(nonSend.replayLogs()).toEqual(['notSendStart'])

    const direct = startFlight({
      sessionId: 'chat-1',
      answers: ['empty-models', 'ready']
    })
    expect(await direct.outcome).toMatchObject({ ok: false, retry: false })
    expect(direct.run).toHaveBeenCalledTimes(1)
    expect(direct.replayLogs()).toEqual([])
  })
})
