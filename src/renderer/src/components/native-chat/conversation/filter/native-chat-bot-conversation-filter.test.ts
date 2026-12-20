import { describe, expect, it } from 'vitest'
import type { NativeChatMessage } from '../../../../../../shared/native-chat/native-chat-types'
import type { BotItemNoteView } from '../../../../../../shared/bots/bot-item-note'
import type { NativeChatTurnStatus } from '../../../../../../shared/native-chat/transcript/turns/native-chat-turn-status'
import { buildNativeChatTranscriptSlots } from '../slots/native-chat-transcript-slots'
import type { NativeChatTranscriptSlotsInput } from '../slots/native-chat-transcript-input'
import {
  nativeChatHidesLiveTurn,
  nativeChatMyConversationSlots
} from './native-chat-bot-conversation-filter'

let clock = 0
const row = (
  id: string,
  role: NativeChatMessage['role'],
  text: string,
  extra: Partial<NativeChatMessage> = {}
): NativeChatMessage => ({
  id,
  role,
  source: 'transcript',
  timestamp: (clock += 1),
  blocks: [{ type: 'text', text }],
  ...extra
})

const mail = (id: string, sender = 'Quill'): NativeChatMessage =>
  row(id, 'user', `${sender} says ${id}.`, {
    from: {
      kind: 'agent',
      senders: [
        {
          party: { address: `term_${id}`, terminalHandle: `term_${id}`, orcaSessionId: null },
          name: sender,
          relation: 'worker'
        }
      ],
      orchestration: { message: 'mail-notice', mailbox: 'term_b', dispatchId: null, messages: [] }
    }
  })

const ITEM = { uid: 'item-7', number: 7, title: 'Export default' }
const askNote = (id: string): NativeChatMessage => ({
  ...row(id, 'system', ''),
  blocks: [],
  botItemNote: {
    noteId: id,
    by: 'bot',
    entries: [
      {
        ...ITEM,
        status: 'working',
        event: 'commented',
        text: 'CSV or JSON?',
        question: { id: 'q1', text: 'CSV or JSON?' }
      },
      { ...ITEM, status: 'needs_you', event: 'status', from: 'working', to: 'needs_you' }
    ]
  } satisfies BotItemNoteView
})

const WORKED: NativeChatTurnStatus = { startedAt: null, thinking: false, workedSeconds: 65 }

function build(
  messages: NativeChatMessage[],
  turnKeys: string[],
  completedByTurn: Record<string, NativeChatTurnStatus> = {}
) {
  const input: NativeChatTranscriptSlotsInput = {
    messages,
    turnKeys,
    liveTurnKey: undefined,
    receipts: new Map(),
    turnStatuses: { active: null, completedByTurn },
    turnDiffs: new Map(),
    expandedTurnKeys: new Set(),
    isWorking: false,
    lifecycleWorking: false,
    workers: [],
    botAnswers: true,
    botChat: true
  }
  return buildNativeChatTranscriptSlots(input)
}

const ids = (slots: readonly { kind: string; message?: NativeChatMessage }[]) =>
  slots.flatMap((slot) => (slot.kind === 'message' && slot.message ? [slot.message.id] : []))

describe('nativeChatMyConversationSlots', () => {
  it('hides a bot-to-bot turn with its reply to the other bot, bar and fold, keeping the owner conversation', () => {
    const messages = [
      row('p1', 'user', 'Please prepare the export.'),
      row('a1', 'assistant', 'On it, I will prepare the export.'),
      mail('m1'),
      row('t1', 'assistant', '', {
        blocks: [{ type: 'tool-call', name: 'Bash', input: { command: 'ls' } }]
      }),
      row('a2', 'assistant', 'NO_REPLY'),
      row('p2', 'user', 'Thanks, ship it.'),
      row('a3', 'assistant', 'Shipped.')
    ]
    const slots = build(messages, ['p1', 'p1', 'm1', 'm1', 'm1', 'p2', 'p2'], { m1: WORKED })
    const all = ids(slots)
    expect(all).toContain('p1')
    const result = nativeChatMyConversationSlots(slots)
    expect(ids(result.slots)).toEqual(['p1', 'a1', 'p2', 'a3'])
    expect(result.hiddenTurns).toBe(1)
    expect(result.slots.some((slot) => slot.kind === 'message' && slot.status !== undefined)).toBe(
      false
    )
  })

  it("keeps a pending Needs you card and the bot's owner-facing words inside a hidden turn", () => {
    const messages = [
      mail('m1'),
      askNote('ask1'),
      row('a1', 'assistant', 'The export is ready. Should I publish it?')
    ]
    const slots = build(messages, ['m1', 'm1', 'm1'])
    const result = nativeChatMyConversationSlots(slots)
    expect(ids(result.slots)).toEqual(['ask1', 'a1'])
    const ask = result.slots.find((slot) => slot.kind === 'message' && slot.message.id === 'ask1')
    expect(ask?.kind === 'message' && ask.needsYou?.length).toBe(1)
  })

  it('keeps the replies of a turn a person started, but drops bot mail that landed inside it', () => {
    const messages = [
      row('p1', 'user', 'Ask Quill to review.'),
      mail('m1'),
      row('a1', 'assistant', 'Asked Quill.'),
      row('a2', 'assistant', 'Done.')
    ]
    const slots = build(messages, ['p1', 'p1', 'p1', 'x'])
    const result = nativeChatMyConversationSlots(slots)
    expect(ids(result.slots)).toEqual(['p1', 'a1', 'a2'])
  })

  it('returns the same rows when nothing is coordination', () => {
    const slots = build([row('p1', 'user', 'Hi'), row('a1', 'assistant', 'Hello.')], ['p1', 'p1'])
    expect(nativeChatMyConversationSlots(slots).slots).toEqual(slots)
  })

  it('tells when the live turn is a coordination turn', () => {
    const slots = build([mail('m1'), row('p1', 'user', 'Hi')], ['m1', 'p1'])
    expect(nativeChatHidesLiveTurn(slots, 'm1')).toBe(true)
    expect(nativeChatHidesLiveTurn(slots, 'p1')).toBe(false)
  })
})
