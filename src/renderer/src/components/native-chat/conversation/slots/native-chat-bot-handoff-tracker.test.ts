import { expect, it } from 'vitest'
import type { NativeChatMessage } from '../../../../../../shared/native-chat/native-chat-types'
import { buildNativeChatTranscriptSlots } from './native-chat-transcript-slots'
import { nativeChatSlotIndexOf } from './native-chat-transcript-slot-selection'
import type { NativeChatTranscriptSlot } from './native-chat-transcript-slots'
import type { NativeChatTranscriptSlotsInput } from './native-chat-transcript-input'
import { nativeChatSlotJournalPosition } from '../../viewport/new-rows/native-chat-new-rows-marker'

let clock = 0
const row = (id: string, role: NativeChatMessage['role'], text: string): NativeChatMessage => ({
  id,
  role,
  source: 'transcript',
  timestamp: (clock += 1),
  blocks: [{ type: 'text', text }]
})

const mail = (id: string): NativeChatMessage => ({
  ...row(id, 'user', `Quill says ${id}.`),
  from: {
    kind: 'agent',
    senders: [
      {
        party: { address: `term_${id}`, terminalHandle: `term_${id}`, orcaSessionId: null },
        name: 'Quill',
        relation: 'worker'
      }
    ],
    orchestration: { message: 'mail-notice', mailbox: 'term_b', dispatchId: null, messages: [] }
  }
})

function shape(slots: readonly NativeChatTranscriptSlot[]): string[] {
  return slots.flatMap((slot) => {
    if (slot.kind !== 'message') {
      return [slot.kind]
    }
    if (slot.handoffs) {
      return [`handoffs:${slot.handoffs.map((message) => message.id).join(',')}`]
    }
    return [slot.message.id]
  })
}

function slotInput(
  messages: NativeChatMessage[],
  { botChat }: { botChat: boolean }
): NativeChatTranscriptSlotsInput {
  return {
    messages,
    turnKeys: messages.map((message) => message.id),
    liveTurnKey: undefined,
    receipts: new Map(),
    turnStatuses: { active: null, completedByTurn: {} },
    turnDiffs: new Map(),
    expandedTurnKeys: new Set(),
    isWorking: false,
    lifecycleWorking: false,
    botAnswers: botChat,
    botChat
  }
}

it("draws one turn's requests to bots as one tracker and leaves every other row where it was", () => {
  const request = (
    id: string,
    toBotId: string,
    fields: { messageId?: string; refusal?: string } = { messageId: `mail-${id}` }
  ): NativeChatMessage => ({
    ...row(id, 'system', `Handed to ${toBotId}`),
    blocks: [
      {
        type: 'text',
        text: `Handed to ${toBotId}`,
        presentation: 'bot-request',
        botRequest: { toBotId, toBotName: toBotId, purpose: 'handoff', subject: id, ...fields }
      }
    ]
  })
  // The host keys none of Orca's request rows to a turn.
  const turns: [string | undefined, NativeChatMessage][] = [
    ['t1', row('ask', 'user', 'Split the launch.')],
    ['t1', row('split', 'assistant', 'Splitting it.')],
    [undefined, request('banner', 'forge')],
    ['t1', mail('worker-start')],
    [undefined, request('refused', 'pulse', { refusal: 'bot_paused' })],
    [undefined, request('post', 'pulse')],
    [undefined, request('market', 'scout')],
    ['t2', row('again', 'user', 'One more.')],
    [undefined, request('lone', 'forge')]
  ]
  const messages = turns.map(([, message], index) => ({
    ...message,
    journalPosition: { sequence: index + 1, index: 0 }
  }))
  const slots = buildNativeChatTranscriptSlots({
    ...slotInput(messages, { botChat: false }),
    turnKeys: turns.map(([turn]) => turn)
  })
  expect(shape(slots)).toEqual([
    'ask',
    'split',
    'handoffs:banner,post,market',
    'worker-start',
    'refused',
    'again',
    'lone'
  ])
  // A request joining the tracker while the reader is away is marked new.
  expect(nativeChatSlotJournalPosition(slots[2]!)).toEqual({ sequence: 7, index: 0 })
  // A link to any of its requests finds the tracker.
  expect(['banner', 'post', 'market'].map((id) => nativeChatSlotIndexOf(slots, id))).toEqual([
    2, 2, 2
  ])
})
