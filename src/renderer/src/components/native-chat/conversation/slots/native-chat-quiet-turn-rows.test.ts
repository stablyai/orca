import { expect, it } from 'vitest'
import { seededItemMailRow } from '../../../../../../shared/bots/bot-item-mail.test-fixture'
import type { NativeChatMessage } from '../../../../../../shared/native-chat/native-chat-types'
import { buildNativeChatTranscriptSlots } from './native-chat-transcript-slots'

const workerRow = (id: string): NativeChatMessage => ({
  id,
  role: 'system',
  source: 'transcript',
  timestamp: 1,
  blocks: [{ type: 'text', text: `Worker ${id}` }],
  agentStart: true,
  agentStartDispatchId: 'dispatch-1'
})

const say = (id: string, text: string): NativeChatMessage => ({
  id,
  role: 'assistant',
  source: 'transcript',
  timestamp: 1,
  blocks: [{ type: 'text', text }]
})

const ANSWERED = [{ items: [{ uid: 'item-1', number: 1 }], wake: { by: 'owner' as const } }]

/** The drawn rows of two same-worker rows with `between` in the middle, oldest merged first. */
function drawnAround(between: NativeChatMessage[], turnKeys: string[]): string[] {
  const slots = buildNativeChatTranscriptSlots({
    messages: [workerRow('first'), ...between, workerRow('last')],
    turnKeys: ['work', ...turnKeys, 'work'],
    liveTurnKey: undefined,
    receipts: new Map(),
    turnStatuses: {
      active: null,
      completedByTurn: {
        mail: { startedAt: 0, workedSeconds: 1, thinking: false, verdict: 'success' }
      }
    },
    turnDiffs: new Map(),
    expandedTurnKeys: new Set(),
    isWorking: false,
    lifecycleWorking: false,
    botAnswers: true,
    botChat: true
  })
  return slots.flatMap((slot) =>
    slot.kind === 'message' && slot.drawsMessage
      ? [[...(slot.message.mergedEvents ?? []).map(({ id }) => id), slot.message.id].join('+')]
      : []
  )
}

it('merges rows about one worker across item mail that draws nothing', () => {
  const merged = ['first+last']
  expect(drawnAround([seededItemMailRow('mail', ANSWERED)], ['work'])).toEqual(merged)
  // Mail answering a connector thread's question.
  const toThread = seededItemMailRow('mail', ANSWERED, { sender: { toConversation: true } })
  expect(drawnAround([toThread], ['work'])).toEqual(merged)
  // A turn that ended with nothing to say hides the mail that opened it.
  const opener = seededItemMailRow('mail', ANSWERED)
  expect(drawnAround([opener, say('reply', 'NO_REPLY')], ['mail', 'mail'])).toEqual(merged)

  expect(drawnAround([opener, say('reply', 'On it.')], ['mail', 'mail'])).toEqual([
    'first',
    'mail',
    'reply',
    'last'
  ])
})
