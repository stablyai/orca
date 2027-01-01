import { expect, it, vi } from 'vitest'
import { GAJAE_CODE_ACP_DIALECT } from '../../gajae-code/gajae-code-acp-dialect'
import type { AcpSessionEvent } from '../protocol/acp-session-events'
import { reportAcpReadySessionUpdate, routeAcpSessionEvent } from './acp-session-event-routing'

function sessionFor(observePhase = vi.fn(), apply = vi.fn(), silentTurnRunning = vi.fn()) {
  return {
    spec: { agent: 'gajae-code' },
    connection: { requestExtension: vi.fn(async () => false) },
    lane: {
      translator: {
        providerSessionId: 'root-1',
        context: { hidden: { withholds: () => false } },
        sessionEvent: () => []
      },
      apply,
      agentTurn: { observePhase, reports: 0 },
      openTurnId: null,
      whenTurnLeaves: vi.fn(async () => undefined)
    },
    options: {
      commandReply: null,
      contextReport: undefined,
      dialect: { ...GAJAE_CODE_ACP_DIALECT, silentTurnRunning }
    },
    permissionModes: undefined,
    turns: {
      running: false,
      activePrompt: undefined,
      syncQueueBoundary: vi.fn(),
      typedCommandSource: () => undefined
    }
  }
}

function routeSession(session: object, event: AcpSessionEvent, at: number) {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: fake session supplies only fields routeAcpSessionEvent reads.
  return routeAcpSessionEvent(session as never, event, at)
}

function reportReady(
  session: object,
  update: Parameters<typeof reportAcpReadySessionUpdate>[1],
  onEvent: Parameters<typeof reportAcpReadySessionUpdate>[2],
  live: boolean
) {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: fake session supplies only fields reportAcpReadySessionUpdate reads.
  return reportAcpReadySessionUpdate(session as never, update, onEvent, false, live)
}

const phase = (
  sessionId: string,
  gjcPhase: 'working' | 'idle',
  replay = false
): AcpSessionEvent => ({
  kind: 'known',
  notification: {
    sessionId,
    update: {
      sessionUpdate: 'session_info_update',
      updatedAt: gjcPhase === 'idle' ? '2026-01-01T00:00:00Z' : null,
      _meta: { gjcPhase }
    },
    ...(replay ? { _meta: { isReplay: true } } : {})
  }
})

it('observes phases only from live root frames, not child or replay frames', () => {
  const observePhase = vi.fn()
  const apply = vi.fn()
  const session = sessionFor(observePhase, apply)
  // Active root turn starts working.
  routeSession(session, phase('root-1', 'working'), 1)
  expect(observePhase).toHaveBeenLastCalledWith('working')
  observePhase.mockClear()
  // A separate child session reporting idle must not end the root turn.
  routeSession(session, phase('child-1', 'idle'), 2)
  expect(observePhase).not.toHaveBeenCalled()
  expect(apply).toHaveBeenCalledTimes(2)
  // A replayed root idle frame is history, not a live end.
  routeSession(session, phase('root-1', 'idle', true), 3)
  expect(observePhase).not.toHaveBeenCalled()
  // A live root idle frame still ends the root turn.
  routeSession(session, phase('root-1', 'idle'), 4)
  expect(observePhase).toHaveBeenCalledWith('ended')
  expect(apply).toHaveBeenCalledTimes(4)
})

it('starts silent-turn follow-up only for live root updates', async () => {
  vi.useFakeTimers()
  try {
    const silentTurnRunning = vi.fn(async () => false)
    const session = sessionFor(vi.fn(), vi.fn(), silentTurnRunning)
    const frame = phase('root-1', 'idle')
    if (frame.kind !== 'known') {
      throw new Error('expected a known session frame')
    }
    const update = frame.notification.update
    reportReady(session, update, vi.fn(), false)
    await vi.advanceTimersByTimeAsync(0)
    expect(silentTurnRunning).not.toHaveBeenCalled()
    reportReady(session, update, vi.fn(), true)
    await vi.advanceTimersByTimeAsync(0)
    expect(silentTurnRunning).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(2_500)
  } finally {
    vi.useRealTimers()
  }
})
