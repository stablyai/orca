import { expect, it } from 'vitest'
import type { NativeChatMessage } from '../../../../../../shared/native-chat/native-chat-types'
import type { BotItemNoteView } from '../../../../../../shared/bots/bot-item-note'
import type { OrchestrationSessionWorker } from '../../../../../../shared/orchestration-session-workers'
import { buildNativeChatTranscriptSlots } from './native-chat-transcript-slots'
import { nativeChatSlotIndexOf, nativeChatSlotKey } from './native-chat-transcript-slot-selection'
import { nativeChatBotFoldCount, nativeChatBotFoldKey } from './native-chat-bot-chat-folds'
import type { NativeChatTranscriptSlot } from './native-chat-transcript-slots'
import type { NativeChatTranscriptSlotsInput } from './native-chat-transcript-input'
import { createNativeChatStreamedTranscript } from './native-chat-transcript-streamed-slots'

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

/** Mail from another bot's agent. */
const mail = (id: string, sender = 'Quill', dispatchId: string | null = null): NativeChatMessage =>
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
      orchestration: { message: 'mail-notice', mailbox: 'term_b', dispatchId, messages: [] }
    }
  })

const note = (id: string, view: BotItemNoteView): NativeChatMessage => ({
  ...row(id, 'system', ''),
  blocks: [],
  botItemNote: view
})

const ITEM = { uid: 'item-7', number: 7, title: 'Export default' }

const commentNote = (id: string): NativeChatMessage =>
  note(id, {
    noteId: id,
    by: 'bot',
    entries: [{ ...ITEM, status: 'working', event: 'commented', text: 'Looked into it.' }]
  })

const askNote = (id: string, questionId?: string): NativeChatMessage =>
  note(id, {
    noteId: id,
    by: 'bot',
    entries: [
      {
        ...ITEM,
        status: 'working',
        event: 'commented',
        text: 'CSV or JSON?',
        ...(questionId ? { question: { id: questionId, text: 'CSV or JSON?' } } : {})
      },
      { ...ITEM, status: 'needs_you', event: 'status', from: 'working', to: 'needs_you' }
    ]
  })

const NO_WORKERS: OrchestrationSessionWorker[] = []

function slotInput(
  messages: NativeChatMessage[],
  {
    botChat = true,
    workers = NO_WORKERS,
    timedRows,
    foldedRequestMail,
    unfoldBotUpdates
  }: Pick<
    NativeChatTranscriptSlotsInput,
    'botChat' | 'workers' | 'timedRows' | 'foldedRequestMail' | 'unfoldBotUpdates'
  > = {}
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
    workers,
    botAnswers: botChat,
    botChat,
    unfoldBotUpdates,
    timedRows,
    foldedRequestMail
  }
}

function slotsOf(
  messages: NativeChatMessage[],
  options?: Parameters<typeof slotInput>[1]
): NativeChatTranscriptSlot[] {
  return buildNativeChatTranscriptSlots(slotInput(messages, options))
}

/** Each drawn row: a fold as `fold:<member ids>`, else its id. */
function shape(slots: readonly NativeChatTranscriptSlot[]): string[] {
  return slots.flatMap((slot) => {
    if (slot.kind !== 'message' || !slot.drawsMessage) {
      return []
    }
    if (slot.updates) {
      return [`fold:${slot.updates.map((message) => message.id).join(',')}`]
    }
    return [slot.message.id]
  })
}

it('folds bot item updates into the fold count and keeps owner item notes visible', () => {
  const botStatus = note('status-done', {
    noteId: 'status-done',
    by: 'bot',
    entries: [{ ...ITEM, status: 'done', event: 'status', from: 'working', to: 'done' }]
  })
  const ownerComment = note('owner-comment', {
    noteId: 'owner-comment',
    by: 'owner',
    entries: [{ ...ITEM, status: 'working', event: 'commented', text: 'Looks good' }]
  })
  const slots = slotsOf([
    row('you', 'user', 'Watch the release.'),
    mail('m1'),
    botStatus,
    commentNote('n1'),
    ownerComment,
    mail('m2'),
    mail('m3')
  ])
  expect(shape(slots)).toEqual(['you', 'fold:m1,status-done,n1', 'owner-comment', 'fold:m2,m3'])
  const firstFold = slots[1]
  expect(firstFold?.kind === 'message' && nativeChatBotFoldCount(firstFold.updates!)).toBe(3)
})

it('folds item questions with surrounding updates while owner answers stay visible and split folds', () => {
  const first = askNote('first-ask', 'e1')
  const legacy = askNote('ambiguous-ask')
  const answer = note('reply', {
    noteId: 'reply',
    by: 'owner',
    entries: [{ ...ITEM, status: 'working', event: 'commented', text: 'CSV', answers: 'e1' }]
  })
  expect(shape(slotsOf([mail('m1'), first, legacy, answer, mail('m2'), mail('m3')]))).toEqual([
    'fold:m1,first-ask,ambiguous-ask',
    'reply',
    'fold:m2,m3'
  ])
})

it('exposes individual loaded update slots during Find and restores the fold key after closing', () => {
  const transcript = createNativeChatStreamedTranscript()
  const older = mail('previous-page')
  const first = mail('first')
  const second = mail('second')
  const latest = [first, second]
  const loaded = [older, ...latest]
  const before = transcript(slotInput(latest), latest, latest).slots
  expect(shape(before)).toEqual(['fold:first,second'])
  const searching = transcript(slotInput(loaded, { unfoldBotUpdates: true }), loaded, loaded).slots
  expect(shape(searching)).toEqual(['previous-page', 'first', 'second'])
  const after = transcript(slotInput(loaded), loaded, loaded).slots
  expect(shape(after)).toEqual(['fold:previous-page,first,second'])
  expect(nativeChatSlotKey(after[0]!)).toBe(nativeChatSlotKey(before[0]!))
})

it('keeps one update plain and folds it with the second, in the same slot', () => {
  const one = slotsOf([row('you', 'user', 'Watch it.'), mail('m1')])
  expect(shape(one)).toEqual(['you', 'm1'])
  const two = slotsOf([row('you', 'user', 'Watch it.'), mail('m1'), mail('m2', 'Harbor')])
  expect(shape(two)).toEqual(['you', 'fold:m1,m2'])
  // The fold keeps its first row's key, so the row turns into the fold in place.
  expect(nativeChatSlotKey(one[1]!)).toBe(nativeChatSlotKey(two[1]!))
})

it("ends a fold at the owner's words, the bot's answer, an owner item note and a failure, while questions fold", () => {
  // The worker that sent m9, by its mailbox address; its Dispatch failed.
  const failed: OrchestrationSessionWorker = {
    dispatchId: 'd-fail',
    taskId: 't',
    runId: 'r',
    title: 'Sync job',
    agent: 'claude',
    state: 'failed',
    liveness: 'exited',
    host: 'local',
    worktreeId: null,
    address: 'term_m9',
    paneKey: null,
    chatSessionId: null,
    startedAt: 0,
    settledAt: 1
  }
  const messages = [
    mail('m1'),
    mail('m2'),
    row('you', 'user', 'Any news?'),
    mail('m3'),
    mail('m4'),
    row('answer', 'assistant', 'Two reviews landed.'),
    mail('m5'),
    mail('m6'),
    askNote('ask'),
    mail('m7'),
    mail('m8'),
    mail('m9', 'Relay', 'd-fail'),
    mail('m10')
  ]
  expect(shape(slotsOf(messages, { workers: [failed] }))).toEqual([
    'fold:m1,m2',
    'you',
    'fold:m3,m4',
    'answer',
    'fold:m5,m6,ask,m7,m8',
    'm9',
    'm10'
  ])
})

it('does not split folds across hidden item notes or already-shown request mail, and keeps fold keys stable when folds merge', () => {
  const hiddenNote = note('empty-hidden', { noteId: 'empty-hidden', by: 'bot', entries: [] })
  expect(shape(slotsOf([mail('m1'), hiddenNote, mail('m2')]))).toEqual(['fold:m1,m2'])

  const hiddenRequestMail = mail('pointer')
  const from = hiddenRequestMail.from!
  hiddenRequestMail.from = {
    ...from,
    orchestration: {
      message: 'mail-notice',
      mailbox: 'term_b',
      dispatchId: null,
      messages: [{ messageId: 'mail-answer', from: 'term_fake', runId: 'run' }]
    }
  }
  const stream = createNativeChatStreamedTranscript()
  const messages = [
    mail('a1'),
    mail('a2'),
    hiddenRequestMail,
    mail('b1'),
    mail('b2'),
    row('reply', 'assistant', 'Visible reply still splits.'),
    mail('c1'),
    mail('c2')
  ]
  const before = stream(slotInput(messages), messages, messages).slots
  expect(shape(before)).toEqual(['fold:a1,a2,pointer,b1,b2', 'reply', 'fold:c1,c2'])
  const merged = stream(
    slotInput(messages, { foldedRequestMail: new Set(['mail-answer']) }),
    messages,
    messages
  ).slots
  expect(shape(merged)).toEqual(['fold:a1,a2,b1,b2', 'reply', 'fold:c1,c2'])
  expect(nativeChatSlotKey(merged[0]!)).toBe(nativeChatSlotKey(before[0]!))
})

it("finds a fold's members by id, for jumps and the reader's place", () => {
  const slots = slotsOf([row('you', 'user', 'Hi'), mail('m1'), mail('m2'), mail('m3')])
  expect(nativeChatSlotIndexOf(slots, 'm2')).toBe(1)
  expect(nativeChatSlotIndexOf(slots, 'm3')).toBe(1)
})

it('keeps a fold open by its oldest row, and counts the rows merged into its members', () => {
  const merged = { ...mail('m2'), mergedEvents: [mail('m1b'), mail('m1a')] }
  const updates = [mail('m0'), merged]
  expect(nativeChatBotFoldKey(updates)).toBe('bot-fold:m0')
  expect(nativeChatBotFoldKey([merged])).toBe('bot-fold:m1a')
  expect(nativeChatBotFoldCount(updates)).toBe(4)
})

it('folds a long run into one slot whatever its length', () => {
  const messages = Array.from({ length: 500 }, (_, index) => mail(`m${index}`))
  const slots = slotsOf(messages)
  expect(slots).toHaveLength(1)
  expect(slots[0]?.kind === 'message' && slots[0].updates?.length).toBe(500)
})

it('leaves failed requests and timed approvals in order and folds around hidden request mail', () => {
  const hidden = mail('pointer')
  const from = hidden.from!
  hidden.from = {
    ...from,
    orchestration: {
      message: 'mail-notice',
      mailbox: 'term_b',
      dispatchId: null,
      messages: [{ messageId: 'mail-answer', from: 'term_fake', runId: 'run' }]
    }
  }
  const timed = mail('approval-anchor')
  const failed = row('request-failed', 'system', 'Not sent')
  failed.blocks = [
    {
      type: 'text',
      text: 'Not sent',
      botRequest: {
        toBotId: 'bot',
        toBotName: 'Pip',
        purpose: 'question',
        subject: 'Check it',
        refusal: 'bot_paused'
      }
    }
  ]
  const sentRequest = row('request-sent', 'system', 'Handed to Pip: Check it')
  sentRequest.blocks = [
    {
      type: 'text',
      text: 'Handed to Pip: Check it',
      botRequest: {
        toBotId: 'bot',
        toBotName: 'Pip',
        purpose: 'handoff',
        subject: 'Check it',
        messageId: 'msg-sent'
      }
    }
  ]
  expect(
    shape(
      slotsOf(
        [
          { ...mail('one'), timestamp: hidden.timestamp! - 1 },
          hidden,
          { ...mail('two'), timestamp: hidden.timestamp! + 0.5 },
          timed,
          failed,
          sentRequest,
          mail('three'),
          mail('four')
        ],
        {
          timedRows: [{ key: 'approval', at: timed.timestamp! }],
          foldedRequestMail: new Set(['mail-answer'])
        }
      )
    )
  ).toEqual(['fold:one,two', 'approval-anchor', 'request-failed', 'fold:request-sent,three,four'])
})

it('keeps a loaded fold key when an earlier page joins it and a worker row is merged', () => {
  const stream = createNativeChatStreamedTranscript()
  const older = mail('previous-page')
  const one = mail('one')
  const two = mail('two')
  const loaded = [one, two]
  const before = stream(slotInput(loaded), loaded, loaded).slots
  const merged = { ...two, mergedEvents: [one] }
  const paged = [older, merged]
  const after = stream(slotInput(paged), paged, paged).slots
  expect(nativeChatSlotKey(before[0]!)).toBe('one')
  expect(nativeChatSlotKey(after[0]!)).toBe('one')
  expect(nativeChatSlotIndexOf(after, 'two')).toBe(0)
  expect(shape(after)).toEqual(['fold:previous-page,two'])
})
