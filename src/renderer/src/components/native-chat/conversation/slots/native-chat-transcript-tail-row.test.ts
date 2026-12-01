import { expect, it } from 'vitest'
import { AGENT_SESSION_STALLED_TURN_SEND_REASON } from '../../../../../../shared/agent-session/delivery/agent-session-stalled-turn-send'
import type { NativeChatMessage } from '../../../../../../shared/native-chat/native-chat-types'
import { stripNoiseMessages } from '../../../../../../shared/native-chat/transcript/messages/native-chat-noise'
import { structuredAgentSessionDeliveryNotices } from '../../session/structured/delivery/structured-agent-session-delivery-notices'
import { transcriptTailRow } from './native-chat-transcript-tail-row'

it('hides opening activity only for a shown pending send before a turn runs', () => {
  const message: NativeChatMessage = {
    id: 'opening',
    role: 'user',
    source: 'transcript',
    timestamp: null,
    blocks: [{ type: 'text', text: 'Explain this tag.' }]
  }
  const opening = {
    liveTurnKey: undefined,
    runningTurnId: null,
    shownRows: [message],
    deliveryNotices: new Map([[message.id, { sending: true as const }]]),
    stopping: false
  }

  expect(transcriptTailRow(true, null, opening)).toBeNull()
  expect(transcriptTailRow(true, null, { ...opening, runningTurnId: 'running' })).toBe('activity')
  expect(transcriptTailRow(true, null, { ...opening, deliveryNotices: undefined })).toBe('activity')

  const shownRows = stripNoiseMessages([
    { ...message, blocks: [{ type: 'text', text: '<system-reminder> Explain this tag.' }] }
  ])
  expect(transcriptTailRow(true, null, { ...opening, shownRows })).toBe('activity')
})

it('skips scanning shownRows when deliveryNotices only contain historical stalled-turn notices', () => {
  const deliveryNotices = structuredAgentSessionDeliveryNotices({
    pending: [],
    submissions: [
      {
        clientMessageId: 'stalled-1',
        dispatchState: 'unknown',
        reason: AGENT_SESSION_STALLED_TURN_SEND_REASON,
        fence: 1,
        origin: 'user',
        body: { kind: 'message', role: 'user', blocks: [{ type: 'text', text: 'hi' }] },
        createdAt: 1,
        updatedAt: 1,
        rejection: null,
        answeredInTurn: null,
        providerIdentity: null,
        queuedMessageId: null
      }
    ],
    agentName: 'Codex',
    startFailures: []
  })
  expect(deliveryNotices.size).toBe(1)
  expect(deliveryNotices.hasSending).toBe(false)

  for (const n of [1_000, 10_000]) {
    let lookups = 0
    const trackedNotices = Object.assign(new Map(deliveryNotices), {
      hasSending: deliveryNotices.hasSending,
      get(key: string) {
        lookups += 1
        return deliveryNotices.get(key)
      }
    })
    const shownRows = Array.from({ length: n }, (_, i) => ({ id: `row-${i}` }))
    expect(
      transcriptTailRow(true, null, {
        liveTurnKey: undefined,
        runningTurnId: null,
        shownRows,
        deliveryNotices: trackedNotices,
        stopping: false
      })
    ).toBe('activity')
    expect(lookups).toBe(0)
  }
})
