import { expect, it } from 'vitest'
import type { NativeChatMessage } from '../../../../../../shared/native-chat/native-chat-types'
import type { AutomationRunMessage } from '../../../../../../shared/automations/automation-run-message'
import type { BotItemNoteView } from '../../../../../../shared/bots/bot-item-note'
import type { OrchestrationSessionWorker } from '../../../../../../shared/orchestration-session-workers'
import type { NativeChatTurnStatus } from '../../../../../../shared/native-chat/transcript/turns/native-chat-turn-status'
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

const moveNote = (id: string): NativeChatMessage =>
  note(id, {
    noteId: id,
    by: 'owner',
    entries: [{ ...ITEM, status: 'canceled', event: 'status', from: 'working', to: 'canceled' }]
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
    resolvedAskMessageIds,
    unfoldBotUpdates
  }: Pick<
    NativeChatTranscriptSlotsInput,
    | 'botChat'
    | 'workers'
    | 'timedRows'
    | 'foldedRequestMail'
    | 'resolvedAskMessageIds'
    | 'unfoldBotUpdates'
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
    foldedRequestMail,
    resolvedAskMessageIds
  }
}

function slotsOf(
  messages: NativeChatMessage[],
  options?: Parameters<typeof slotInput>[1]
): NativeChatTranscriptSlot[] {
  return buildNativeChatTranscriptSlots(slotInput(messages, options))
}

/** Each drawn row: a fold as `fold:<member ids>`, a card as `needs-you:<uids>`, else its id. */
function shape(slots: readonly NativeChatTranscriptSlot[]): string[] {
  return slots.flatMap((slot) => {
    if (slot.kind !== 'message' || !slot.drawsMessage) {
      return []
    }
    if (slot.updates) {
      return [`fold:${slot.updates.map((message) => message.id).join(',')}`]
    }
    if (slot.needsYou) {
      return [`needs-you:${slot.needsYou.map((item) => item.uid).join(',')}`]
    }
    return [slot.message.id]
  })
}

it('hides item comments and status moves and keeps Needs you asks on desktop bot chat, paired hosts, and group rooms', () => {
  const ownerComment = note('owner-c', {
    noteId: 'owner-c',
    by: 'owner',
    entries: [{ ...ITEM, status: 'working', event: 'commented', text: 'Ship it.' }]
  })
  const messages = [
    row('you', 'user', 'Watch the release.'),
    commentNote('n1'),
    ownerComment,
    moveNote('n2'),
    askNote('n3', 'e3')
  ]
  expect(shape(slotsOf(messages, { botChat: true }))).toEqual(['you', 'needs-you:item-7'])
  expect(shape(slotsOf(messages, { botChat: false }))).toEqual(['you', 'needs-you:item-7'])
  expect(
    shape(buildNativeChatTranscriptSlots({ ...slotInput(messages), botChat: undefined }))
  ).toEqual(['you', 'needs-you:item-7'])
})

it('keeps structured and legacy asks in the transcript after later owner writes', () => {
  const first = askNote('first-ask', 'e1')
  const legacy = askNote('ambiguous-ask')
  const current = askNote('current-ask', 'e4')
  const answer = note('reply', {
    noteId: 'reply',
    by: 'owner',
    entries: [{ ...ITEM, status: 'working', event: 'commented', text: 'CSV' }]
  })
  const cards = (messages: NativeChatMessage[]) =>
    slotsOf(messages).flatMap((slot) => (slot.kind === 'message' ? (slot.needsYou ?? []) : []))
  const expected = [
    { uid: ITEM.uid, questionId: 'e1', question: 'CSV or JSON?' },
    { uid: ITEM.uid, question: 'CSV or JSON?' },
    { uid: ITEM.uid, questionId: 'e4', question: 'CSV or JSON?' }
  ]
  expect(cards([first, legacy, current])).toEqual(expected)
  expect(cards([first, legacy, current, answer, moveNote('canceled')])).toEqual(expected)
  expect(shape(slotsOf([current, answer]))).toEqual(['needs-you:item-7'])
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

it("ends a fold at the owner's words, the bot's answer, a Needs you card and a failure", () => {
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
    'fold:m5,m6',
    'needs-you:item-7',
    'fold:m7,m8',
    'm9',
    'm10'
  ])
})

it('folds updates across item rows the chat leaves out', () => {
  expect(shape(slotsOf([mail('m1'), commentNote('n1'), mail('m2')]))).toEqual(['fold:m1,m2'])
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

it('leaves failed requests and timed approvals in order and skips hidden request mail without splitting folds', () => {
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
  expect(
    shape(
      slotsOf(
        [
          { ...mail('one'), timestamp: hidden.timestamp! - 1 },
          hidden,
          { ...mail('two'), timestamp: hidden.timestamp! + 0.5 },
          timed,
          failed,
          mail('three'),
          mail('four')
        ],
        {
          timedRows: [{ key: 'approval', at: timed.timestamp! }],
          foldedRequestMail: new Set(['mail-answer'])
        }
      )
    )
  ).toEqual(['fold:one,two', 'approval-anchor', 'request-failed', 'fold:three,four'])
})

it('keeps bot handoffs outside quiet folds so their reply can be read without opening a group', () => {
  const reopened: NativeChatMessage = { ...mail('reopened', 'Quill'), agentStart: true }
  const sentRequest: NativeChatMessage = {
    ...row('handed-to', 'system', 'Handed to Search'),
    blocks: [
      {
        type: 'text',
        text: 'Handed to Search',
        presentation: 'bot-request',
        botRequest: {
          toBotId: 'b2',
          toBotName: 'Search',
          purpose: 'handoff',
          subject: 'PR 892: review fixes',
          messageId: 'msg-sent'
        }
      }
    ]
  }
  const sentQuestion: NativeChatMessage = {
    ...row('asked-bot', 'system', 'Asked Search'),
    blocks: [
      {
        type: 'text',
        text: 'Asked Search',
        presentation: 'bot-request',
        botRequest: {
          toBotId: 'b2',
          toBotName: 'Search',
          purpose: 'question',
          subject: 'Which logs?',
          messageId: 'msg-question'
        }
      }
    ]
  }
  const sentSession: NativeChatMessage = {
    ...row('sent-session', 'system', 'Handed to Audit: Check logs'),
    blocks: [
      {
        type: 'text',
        text: 'Handed to Audit: Check logs',
        presentation: 'sent-session-request',
        sentSessionRequest: {
          purpose: 'handoff',
          recipient: 'Audit',
          subject: 'Check logs'
        }
      }
    ]
  }
  const imported: NativeChatMessage = {
    ...row('import-done', 'system', 'Import finished'),
    blocks: [
      {
        type: 'text',
        text: 'Import finished',
        presentation: 'bot-import-done',
        botImportDone: {
          app: 'OpenClaw',
          name: 'Relay',
          botId: 'b1',
          created: [],
          stayed: [],
          paused: 0
        }
      }
    ]
  }
  const offer: NativeChatMessage = {
    ...row('offer', 'system', 'Connect Slack'),
    blocks: [
      {
        type: 'text',
        text: 'Connect Slack',
        presentation: 'connector-offer',
        connectorOffer: { botId: 'b1', source: 'slack' }
      }
    ]
  }
  expect(
    shape(
      slotsOf([
        reopened,
        sentRequest,
        sentSession,
        sentQuestion,
        askNote('ask', 'q1'),
        imported,
        mail('m1'),
        offer,
        mail('m2')
      ])
    )
  ).toEqual([
    'reopened',
    'handed-to',
    'fold:sent-session,asked-bot',
    'needs-you:item-7',
    'fold:import-done,m1',
    'offer',
    'm2'
  ])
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

it('estimates folded updates, handoffs, and clamped Needs you rows as one line despite long bodies', () => {
  const longBody = 'Long update body line.\n'.repeat(100)
  const imported: NativeChatMessage = {
    ...row('import-lead', 'system', longBody),
    blocks: [
      {
        type: 'text',
        text: longBody,
        presentation: 'bot-import-done',
        botImportDone: {
          app: 'OpenClaw',
          name: 'Relay',
          botId: 'b1',
          created: [],
          stayed: [],
          paused: 0
        }
      }
    ]
  }
  const handoff: NativeChatMessage = {
    ...row('handoff', 'system', longBody),
    blocks: [
      {
        type: 'text',
        text: longBody,
        presentation: 'sent-session-request',
        sentSessionRequest: {
          purpose: 'handoff',
          recipient: 'Audit',
          subject: 'Check logs'
        }
      }
    ]
  }
  const askWithLongBody: NativeChatMessage = {
    ...askNote('long-ask', 'q-long'),
    blocks: [{ type: 'text', text: longBody }]
  }
  const reply = row('long-reply', 'assistant', longBody)

  const slots = slotsOf([
    imported,
    mail('m-fold'),
    reply,
    askWithLongBody,
    row('you', 'user', 'On it.'),
    handoff
  ])
  expect(shape(slots)).toEqual([
    'fold:import-lead,m-fold',
    'long-reply',
    'needs-you:item-7',
    'you',
    'handoff'
  ])
  expect(slots[0]!.estimatedHeight).toBe(28)
  expect(slots[1]!.estimatedHeight).toBeGreaterThan(200)
  expect(slots[2]!.estimatedHeight).toBe(28)
  expect(slots[4]!.estimatedHeight).toBe(28)
})

it('folds botContext, tidyUp, agent status notes, and resolved asks into one unbroken update fold while leaving open asks standalone', () => {
  const contextNotice = row('ctx-1', 'system', 'Updated soul applied', {
    blocks: [
      {
        type: 'text',
        text: 'Updated soul applied · Memory edited outside this chat',
        presentation: 'bot-context',
        botContext: { botId: 'b1', changed: ['soul', 'memory'] }
      }
    ]
  })
  const tidyNotice = row('tidy-1', 'system', 'Tidied memory · 2 changes', {
    blocks: [
      {
        type: 'text',
        text: 'Tidied memory · 2 changes',
        presentation: 'bot-tidy-up',
        tidyUp: { botId: 'b1', changes: 2 }
      }
    ]
  })
  const agentStatus = note('status-1', {
    noteId: 'w-status-1',
    by: 'bot',
    entries: [{ ...ITEM, status: 'working', event: 'status', from: 'planned', to: 'working' }]
  })
  const resolvedStructuredAsk = askNote('ask-resolved', 'e1')
  const resolvedLegacyAsk = askNote('ask-legacy-resolved')
  const openAsk = askNote('ask-open', 'e9')
  const messages = [
    mail('m1'),
    agentStatus,
    resolvedStructuredAsk,
    contextNotice,
    tidyNotice,
    resolvedLegacyAsk,
    mail('m2'),
    openAsk,
    mail('m3')
  ]
  const resolved = new Set(['ask-resolved', 'ask-legacy-resolved'])
  expect(shape(slotsOf(messages, { resolvedAskMessageIds: resolved }))).toEqual([
    'fold:m1,status-1,ask-resolved,ctx-1,tidy-1,ask-legacy-resolved,m2',
    'needs-you:item-7',
    'm3'
  ])
})

it('renders pre-change transcripts cleanly: restores agent status moves, keeps legacy asks working, and hides owner/teammate notes', () => {
  const legacyOwnerMove = note('legacy-owner-move', {
    noteId: 'm-old-1',
    by: 'owner',
    entries: [{ ...ITEM, status: 'done', event: 'status', from: 'working', to: 'done' }]
  })
  const legacyTeammateComment = note('legacy-teammate-comment', {
    noteId: 'm-old-2',
    by: 'owner',
    entries: [{ ...ITEM, status: 'working', event: 'commented', text: 'Looks good to me.' }]
  })
  const legacyBotCreated = note('legacy-bot-made', {
    noteId: 'w-old-1',
    by: 'bot',
    entries: [{ ...ITEM, status: 'working', event: 'made' }]
  })
  const legacyAskWithoutId = askNote('legacy-ask-no-id')
  const messages = [
    row('you', 'user', 'Check the release.'),
    legacyOwnerMove,
    legacyTeammateComment,
    legacyBotCreated,
    mail('worker-1'),
    legacyAskWithoutId
  ]
  // Before live status loads, legacy ask stays standalone while agent status folds with worker mail.
  expect(shape(slotsOf(messages))).toEqual([
    'you',
    'fold:legacy-bot-made,worker-1',
    'needs-you:item-7'
  ])
  // Once live status confirms legacy ask moved on, it folds into the same update group.
  expect(
    shape(slotsOf(messages, { resolvedAskMessageIds: new Set(['legacy-ask-no-id']) }))
  ).toEqual(['you', 'fold:legacy-bot-made,worker-1,legacy-ask-no-id'])
})

const waitRun = (runId: string): AutomationRunMessage => ({
  runId,
  automation: {
    id: 'wait-1',
    name: 'Wait for CI',
    enabled: true,
    nextRunAt: 0,
    updatedAt: 0,
    dtstart: 0,
    rrule: '',
    once: {},
    workspaceId: null
  },
  trigger: 'event',
  wait: { kind: 'event', at: 1 },
  instructionsLength: 0
})

const waitOver = (id: string, runId: string): NativeChatMessage =>
  row(id, 'user', 'Check CI.', { automationRun: waitRun(runId) })

const runNotStarted = (id: string, runId: string): NativeChatMessage => ({
  ...row(id, 'system', ''),
  blocks: [],
  automationRunNotStarted: {
    run: waitRun(runId),
    actsFor: [],
    error: 'Chat was busy',
    text: 'Check CI.',
    at: 1
  }
})

const toolOnly = (id: string, command = 'gh pr checks 1'): NativeChatMessage => ({
  ...row(id, 'assistant', ''),
  blocks: [{ type: 'tool-call', name: 'Bash', input: { command }, callId: id, state: 'completed' }]
})

const SUCCEEDED: NativeChatTurnStatus = {
  startedAt: 0,
  thinking: false,
  workedSeconds: 4,
  verdict: 'success'
}

it('folds a bot-chat wait turn that ran only tools with no text, while keeping visible work, failures, and non-bot turns out', () => {
  const quietTool = [mail('m1'), waitOver('w-quiet', 'r-quiet'), toolOnly('t-quiet')]
  const quietSlots = buildNativeChatTranscriptSlots({
    ...slotInput(quietTool),
    turnKeys: ['m1', 'w-quiet', 'w-quiet'],
    turnStatuses: { active: null, completedByTurn: { 'w-quiet': SUCCEEDED } }
  })
  expect(shape(quietSlots)).toEqual(['fold:m1,w-quiet'])
  expect(quietSlots[0]?.kind === 'message' && quietSlots[0].status).toBeUndefined()

  // Non-bot chat leaves the exact same tool-only turn with its status bar.
  const nonBotSlots = buildNativeChatTranscriptSlots({
    ...slotInput(quietTool, { botChat: false }),
    turnKeys: ['m1', 'w-quiet', 'w-quiet'],
    turnStatuses: { active: null, completedByTurn: { 'w-quiet': SUCCEEDED } }
  })
  const nonBotWait = nonBotSlots.find(
    (slot) => slot.kind === 'message' && slot.message.id === 'w-quiet'
  )
  expect(nonBotWait?.kind === 'message' && nonBotWait.status).toEqual(SUCCEEDED)

  // Visible prose, PR creation, image, diff, failure, interruption, or still running stay out.
  const proseSlots = buildNativeChatTranscriptSlots({
    ...slotInput([
      mail('m1'),
      mail('m2'),
      waitOver('w-prose', 'r-prose'),
      toolOnly('t-1'),
      row('reply', 'assistant', 'CI passed.')
    ]),
    turnKeys: ['m1', 'm2', 'w-prose', 'w-prose', 'w-prose'],
    turnStatuses: { active: null, completedByTurn: { 'w-prose': SUCCEEDED } }
  })
  expect(shape(proseSlots)).toEqual(['fold:m1,m2', 'w-prose', 'reply'])
  expect(proseSlots[1]?.kind === 'message' && proseSlots[1].status).toEqual(SUCCEEDED)

  const proseThenToolSlots = buildNativeChatTranscriptSlots({
    ...slotInput([
      mail('m1'),
      mail('m2'),
      waitOver('w-pt', 'r-pt'),
      row('note', 'assistant', 'Checking CI.'),
      toolOnly('t-pt')
    ]),
    turnKeys: ['m1', 'm2', 'w-pt', 'w-pt', 'w-pt'],
    turnStatuses: { active: null, completedByTurn: { 'w-pt': SUCCEEDED } }
  })
  expect(shape(proseThenToolSlots)).toEqual(['fold:m1,m2', 'w-pt', 'note'])

  const sysErrorRow: NativeChatMessage = {
    ...row('sys-err', 'system', ''),
    blocks: [{ type: 'text', text: 'Rate limit reached', tone: 'error' }]
  }
  const sysErrorSlots = buildNativeChatTranscriptSlots({
    ...slotInput([
      mail('m1'),
      mail('m2'),
      waitOver('w-err', 'r-err'),
      toolOnly('t-err'),
      sysErrorRow
    ]),
    turnKeys: ['m1', 'm2', 'w-err', 'w-err', 'w-err'],
    turnStatuses: { active: null, completedByTurn: { 'w-err': SUCCEEDED } }
  })
  expect(shape(sysErrorSlots)).toEqual(['fold:m1,m2', 'w-err', 'sys-err'])

  // Failed tool calls or error tool results keep a marker-less turn out even with a success verdict.
  const failedCall: NativeChatMessage = {
    ...row('t-call-fail', 'assistant', ''),
    blocks: [
      {
        type: 'tool-call',
        name: 'Bash',
        input: { command: 'exit 1' },
        callId: 'c-fail',
        state: 'failed'
      }
    ]
  }
  const failedCallSlots = buildNativeChatTranscriptSlots({
    ...slotInput([mail('m1'), mail('m2'), waitOver('w-tf', 'r-tf'), failedCall]),
    turnKeys: ['m1', 'm2', 'w-tf', 'w-tf'],
    turnStatuses: { active: null, completedByTurn: { 'w-tf': SUCCEEDED } }
  })
  expect(shape(failedCallSlots)).toEqual(['fold:m1,m2', 'w-tf'])
  expect(failedCallSlots[1]?.kind === 'message' && failedCallSlots[1].status).toEqual(SUCCEEDED)

  const errorResultCall: NativeChatMessage = {
    ...row('t-res-err', 'assistant', ''),
    blocks: [
      {
        type: 'tool-call',
        name: 'Bash',
        input: { command: 'exit 1' },
        callId: 'c-res',
        state: 'completed'
      },
      { type: 'tool-result', callId: 'c-res', output: 'boom', isError: true }
    ]
  }
  const errorResultSlots = buildNativeChatTranscriptSlots({
    ...slotInput([mail('m1'), mail('m2'), waitOver('w-re', 'r-re'), errorResultCall]),
    turnKeys: ['m1', 'm2', 'w-re', 'w-re'],
    turnStatuses: { active: null, completedByTurn: { 'w-re': SUCCEEDED } }
  })
  expect(shape(errorResultSlots)).toEqual(['fold:m1,m2', 'w-re'])
  expect(errorResultSlots[1]?.kind === 'message' && errorResultSlots[1].status).toEqual(SUCCEEDED)

  // A brand-new chat's first turn that only ran tools keeps its turn bar (matching nativeChatBotIntroTurn).
  const kickoff = row('intro', 'user', '', { orcaNotice: 'bot-created' })
  const kickoffSlots = buildNativeChatTranscriptSlots({
    ...slotInput([kickoff, toolOnly('t-import')]),
    turnKeys: ['intro', 'intro'],
    turnStatuses: { active: null, completedByTurn: { intro: SUCCEEDED } }
  })
  expect(kickoffSlots[0]?.kind === 'message' && kickoffSlots[0].status).toEqual(SUCCEEDED)

  const prSlots = buildNativeChatTranscriptSlots({
    ...slotInput([
      mail('m1'),
      mail('m2'),
      waitOver('w-pr', 'r-pr'),
      toolOnly('t-pr', 'gh pr create --fill')
    ]),
    turnKeys: ['m1', 'm2', 'w-pr', 'w-pr'],
    turnStatuses: { active: null, completedByTurn: { 'w-pr': SUCCEEDED } }
  })
  expect(shape(prSlots)).toEqual(['fold:m1,m2', 'w-pr'])
  expect(prSlots[1]?.kind === 'message' && prSlots[1].status).toEqual(SUCCEEDED)

  const imageRow: NativeChatMessage = {
    ...row('img', 'assistant', ''),
    blocks: [{ type: 'image-ref', path: '/tmp/shot.png' }]
  }
  const imageSlots = buildNativeChatTranscriptSlots({
    ...slotInput([mail('m1'), mail('m2'), waitOver('w-img', 'r-img'), toolOnly('t-img'), imageRow]),
    turnKeys: ['m1', 'm2', 'w-img', 'w-img', 'w-img'],
    turnStatuses: { active: null, completedByTurn: { 'w-img': SUCCEEDED } }
  })
  expect(shape(imageSlots)).toEqual(['fold:m1,m2', 'w-img', 'img'])

  const diffSlots = buildNativeChatTranscriptSlots({
    ...slotInput([mail('m1'), mail('m2'), waitOver('w-diff', 'r-diff'), toolOnly('t-diff')]),
    turnKeys: ['m1', 'm2', 'w-diff', 'w-diff'],
    turnStatuses: { active: null, completedByTurn: { 'w-diff': SUCCEEDED } },
    turnDiffs: new Map([
      [
        'w-diff',
        {
          files: [],
          added: 1,
          removed: 0,
          truncated: false
        }
      ]
    ])
  })
  expect(shape(diffSlots)).toEqual(['fold:m1,m2', 'w-diff'])
  expect(diffSlots[1]?.kind === 'message' && diffSlots[1].status).toEqual(SUCCEEDED)

  const failedTurn: NativeChatTurnStatus = { ...SUCCEEDED, verdict: 'failure' }
  const failedSlots = buildNativeChatTranscriptSlots({
    ...slotInput([mail('m1'), mail('m2'), waitOver('w-fail', 'r-fail'), toolOnly('t-fail')]),
    turnKeys: ['m1', 'm2', 'w-fail', 'w-fail'],
    turnStatuses: { active: null, completedByTurn: { 'w-fail': failedTurn } }
  })
  expect(shape(failedSlots)).toEqual(['fold:m1,m2', 'w-fail'])
  expect(failedSlots[1]?.kind === 'message' && failedSlots[1].status).toEqual(failedTurn)

  const interruptedTurn: NativeChatTurnStatus = { ...SUCCEEDED, verdict: 'interruption' }
  const interruptedSlots = buildNativeChatTranscriptSlots({
    ...slotInput([mail('m1'), mail('m2'), waitOver('w-int', 'r-int'), toolOnly('t-int')]),
    turnKeys: ['m1', 'm2', 'w-int', 'w-int'],
    turnStatuses: { active: null, completedByTurn: { 'w-int': interruptedTurn } }
  })
  expect(shape(interruptedSlots)).toEqual(['fold:m1,m2', 'w-int'])

  const runningStatus: NativeChatTurnStatus = { startedAt: 0, thinking: false, workedSeconds: null }
  const liveSlots = buildNativeChatTranscriptSlots({
    ...slotInput([mail('m1'), mail('m2'), waitOver('w-live', 'r-live'), toolOnly('t-live')]),
    turnKeys: ['m1', 'm2', 'w-live', 'w-live'],
    liveTurnKey: 'w-live',
    isWorking: true,
    turnStatuses: { active: runningStatus, completedByTurn: {} }
  })
  expect(shape(liveSlots)).toEqual(['fold:m1,m2', 'w-live', 't-live'])
})

it('folds a recovered wait run that earlier failed to start once it succeeds quietly, while keeping actual start failures out', () => {
  const recovered = [
    mail('m1'),
    runNotStarted('fail-1', 'r-rec'),
    waitOver('w-rec', 'r-rec'),
    toolOnly('t-rec')
  ]
  const recoveredSlots = buildNativeChatTranscriptSlots({
    ...slotInput(recovered),
    turnKeys: ['m1', undefined, 'w-rec', 'w-rec'],
    turnStatuses: { active: null, completedByTurn: { 'w-rec': SUCCEEDED } }
  })
  expect(shape(recoveredSlots)).toEqual(['fold:m1,w-rec'])
  expect(
    recoveredSlots[0]?.kind === 'message' &&
      recoveredSlots[0].updates &&
      nativeChatBotFoldCount(recoveredSlots[0].updates)
  ).toBe(3)

  // A recovered run whose turn failed still stays out with its turn bar.
  const failedAfterRetry = buildNativeChatTranscriptSlots({
    ...slotInput(recovered),
    turnKeys: ['m1', undefined, 'w-rec', 'w-rec'],
    turnStatuses: {
      active: null,
      completedByTurn: { 'w-rec': { ...SUCCEEDED, verdict: 'failure' } }
    }
  })
  expect(shape(failedAfterRetry)).toEqual(['m1', 'w-rec'])

  // A run whose row still shows a start failure stays out of the fold.
  const unrecovered = [
    mail('m1'),
    mail('m2'),
    runNotStarted('fail-only-1', 'r-bad'),
    runNotStarted('fail-only-2', 'r-bad'),
    mail('m3')
  ]
  const unrecoveredSlots = buildNativeChatTranscriptSlots({
    ...slotInput(unrecovered),
    turnKeys: ['m1', 'm2', undefined, undefined, 'm3']
  })
  expect(shape(unrecoveredSlots)).toEqual(['fold:m1,m2', 'fail-only-2', 'm3'])
})
