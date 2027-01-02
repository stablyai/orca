import { afterEach, describe, expect, it, vi } from 'vitest'
import type {
  AgentJournalRenderItem,
  AgentJournalSubmission
} from '#shared/agent-session/journal/agent-session-journal-types'
import { startStructuredAgentSessionLiveRead } from '#shared/agent-session/view/live-read/structured-agent-session-live-read'
import {
  EMPTY_STRUCTURED_AGENT_SESSION,
  reduceStructuredAgentSession,
  type StructuredAgentSessionState
} from '#shared/agent-session/view/live-read/structured-agent-session-reducer'
import { projectQueuedMessageCards } from '#shared/agent-session/view/structured-agent-session-queued-cards'
import { subscribeStructuredSessionRetryNow } from './use-structured-agent-session-read'

const M1_ID = 'm1-client-id'
const M1_ITEM: AgentJournalRenderItem = {
  itemId: `orca:${M1_ID}`,
  sequence: 2,
  revision: 0,
  observedAt: 1000,
  body: { kind: 'message', role: 'user', blocks: [{ type: 'text', text: 'Reply with M1' }] }
}
const M1_PENDING: AgentJournalSubmission = {
  clientMessageId: M1_ID,
  submittedAt: 1000,
  fence: 1,
  payloadFingerprint: 'fp-m1',
  dispatchState: 'pending',
  providerItemId: null,
  reason: null,
  resolvedAt: null
}
const M1_REJECTED: AgentJournalSubmission = {
  ...M1_PENDING,
  dispatchState: 'rejected',
  rejection: { kind: 'hostRestarted' },
  queuedMessageId: M1_ID,
  resolvedAt: 2000
}
const M1_CARD = {
  messageId: M1_ID,
  position: 1,
  state: 'waiting' as const,
  paused: true as const,
  pausedReason: 'send_failed' as const,
  body: {
    kind: 'message' as const,
    role: 'user' as const,
    blocks: [{ type: 'text' as const, text: 'Reply with M1' }]
  },
  createdAt: 1000
}

async function flushMicrotasks(rounds = 6): Promise<void> {
  for (let i = 0; i < rounds; i++) {
    await Promise.resolve()
  }
}

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('local structured chat backend wake', () => {
  it('wakes immediately on backendReady and portReplaced after backoff growth, and recovers when wake arrives before a doomed open rejects', async () => {
    vi.useFakeTimers()

    const readyListeners = new Set<(incarnation: string) => void>()
    const portListeners = new Set<() => void>()
    vi.stubGlobal('window', {
      api: {
        agentStatus: {
          onBackendReady: (cb: (incarnation: string) => void) => {
            readyListeners.add(cb)
            return () => readyListeners.delete(cb)
          }
        },
        fs: {
          onPortReplaced: (cb: () => void) => {
            portListeners.add(cb)
            return () => portListeners.delete(cb)
          }
        }
      }
    })

    let state: StructuredAgentSessionState = reduceStructuredAgentSession(
      EMPTY_STRUCTURED_AGENT_SESSION,
      {
        type: 'event',
        opensSubscription: true,
        event: {
          type: 'snapshot',
          sessionId: 'sess-1',
          page: {
            sessionId: 'sess-1',
            epoch: 'e1',
            direction: 'tail',
            items: [M1_ITEM],
            removedItemIds: [],
            submissions: [M1_PENDING],
            window: {
              oldest: { epoch: 'e1', sequence: 2 },
              newest: { epoch: 'e1', sequence: 2 },
              nextCursor: { epoch: 'e1', sequence: 2 }
            },
            hasOlder: false,
            hasNewer: false,
            liveCursor: { epoch: 'e1', sequence: 2 }
          },
          fence: 1,
          queuedMessages: []
        }
      }
    )

    const stream: {
      activeError: ((err: unknown) => void) | null
      doomedReject: (() => void) | null
      armDoomed: boolean
    } = {
      activeError: null,
      doomedReject: null,
      armDoomed: false
    }
    let deliverRecovered = false
    let openCount = 0

    const live = startStructuredAgentSessionLiveRead({
      sessionId: 'sess-1',
      getCursor: () => state.cursor,
      applyEvent: (event, options) => {
        state = reduceStructuredAgentSession(state, { type: 'event', event, ...options })
      },
      applyError: () => {},
      onContactLost: () => {},
      onHistoryReadInvalidated: () => {},
      readCurrentRequests: async () => ({
        marker: {
          contract: 'agent-session.current-requests.v1' as const,
          sessionId: 'sess-1',
          epoch: 'e1',
          publisher: 'p',
          revision: 0,
          owner: 'o',
          version: 'v1'
        },
        json: '[]',
        nextCursor: null
      }),
      subscribeRetryNow: (retry) => subscribeStructuredSessionRetryNow(null, retry),
      subscribe: async (_params, onEvent, onError) => {
        openCount += 1
        let aborted = false
        if (stream.armDoomed) {
          stream.armDoomed = false
          stream.doomedReject = () => {
            if (!aborted) {
              onError({ code: 'backend_runtime_unavailable', message: 'doomed start rejected' })
            }
          }
          return {
            unsubscribe: () => {
              aborted = true
            }
          }
        }
        stream.activeError = onError
        onEvent({
          type: 'batch',
          sessionId: 'sess-1',
          batch: {
            cursor: { epoch: 'e1', sequence: deliverRecovered ? 3 : 2 },
            items: [],
            removedItemIds: [],
            submissions: deliverRecovered ? [M1_REJECTED] : []
          },
          fence: 1,
          queuedMessages: deliverRecovered ? [M1_CARD] : []
        })
        return {
          unsubscribe: () => {
            aborted = true
            if (stream.activeError === onError) {
              stream.activeError = null
            }
          }
        }
      }
    })

    const cards = () =>
      projectQueuedMessageCards(state.queuedMessages, state.submissions, {
        chatAgent: 'claude',
        agentWorking: false,
        queuePaused: false
      })

    try {
      await flushMicrotasks()
      expect(openCount).toBe(1)

      // Escalate reconnect backoff past 12 s via 4 short losses (< 10 s stable stream).
      for (let k = 0; k < 4; k++) {
        stream.activeError?.({ code: 'backend_runtime_unavailable', message: 'lost' })
        await vi.advanceTimersByTimeAsync(750 * 2 ** k + 10)
        await flushMicrotasks()
      }

      // 1) Wake while backoff timer is sleeping (12 s): onBackendReady wakes immediately.
      const opensBeforeReady = openCount
      stream.activeError?.({ code: 'backend_runtime_unavailable', message: 'lost' })
      await flushMicrotasks()
      readyListeners.forEach((fn) => fn('inc-2'))
      await flushMicrotasks()
      expect(openCount).toBe(opensBeforeReady + 1)

      // 2) Same-incarnation port replacement wakes immediately too.
      const opensBeforePort = openCount
      stream.activeError?.({ code: 'backend_runtime_unavailable', message: 'port replaced' })
      await flushMicrotasks()
      portListeners.forEach((fn) => fn())
      await flushMicrotasks()
      expect(openCount).toBe(opensBeforePort + 1)

      // 3) Re-escalate to >= 12 s, start a doomed open (live-read believes connected === true),
      //    deliver onBackendReady BEFORE the doomed open rejects -> retry resets to 750 ms (< 1 s) and shows card.
      for (let k = 0; k < 4; k++) {
        stream.activeError?.({ code: 'backend_runtime_unavailable', message: 'lost' })
        await vi.advanceTimersByTimeAsync(750 * 2 ** k + 10)
        await flushMicrotasks()
      }
      stream.armDoomed = true
      stream.activeError?.({ code: 'backend_runtime_unavailable', message: 'lost before doomed' })
      await vi.advanceTimersByTimeAsync(12_050)
      await flushMicrotasks()
      const triggerDoomedReject = stream.doomedReject
      stream.doomedReject = null
      deliverRecovered = true

      // Wake fires while live-read still believes connected === true; then doomed start rejects.
      readyListeners.forEach((fn) => fn('inc-3'))
      triggerDoomedReject?.()
      await vi.advanceTimersByTimeAsync(800)
      await flushMicrotasks()
      expect(cards().map((c) => c.messageId)).toEqual([M1_ID])

      // 4) Plain single restart: opens the chat stream once when ready fires.
      const opensBeforePlain = openCount
      stream.activeError?.({ code: 'backend_runtime_unavailable', message: 'single restart' })
      await flushMicrotasks()
      readyListeners.forEach((fn) => fn('inc-4'))
      await flushMicrotasks()
      expect(openCount).toBe(opensBeforePlain + 1)
    } finally {
      live.dispose()
    }
  })
})
