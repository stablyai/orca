import { describe, expect, it } from 'vitest'
import type { NativeChatMessage } from '../../../../../../shared/native-chat/native-chat-types'
import type { BotItemNoteView } from '../../../../../../shared/bots/bot-item-note'
import type { NativeChatTurnStatus } from '../../../../../../shared/native-chat/transcript/turns/native-chat-turn-status'
import { buildNativeChatTranscriptSlots } from '../slots/native-chat-transcript-slots'
import type { NativeChatTranscriptSlotsInput } from '../slots/native-chat-transcript-input'
import { nativeChatMyConversationSlots } from './native-chat-bot-conversation-filter'
import type { AutomationRunMessage } from '../../../../../../shared/automations/automation-run-message'
import type { OrchestrationSessionWorker } from '../../../../../../shared/orchestration-session-workers'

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

/** A wait's run that answers back into the connector thread the owner asked in. */
const connectorRun = (id: string): NativeChatMessage =>
  row(id, 'user', 'The wait finished.', {
    automationRun: {
      runId: 'r1',
      automation: {
        id: 'a',
        name: 'Wait',
        enabled: true,
        nextRunAt: null,
        updatedAt: 0,
        dtstart: null,
        rrule: null,
        workspaceId: null
      },
      trigger: 'manual',
      toConversation: true,
      instructionsLength: 0
    } as unknown as AutomationRunMessage
  })

const FAILED_WORKER: OrchestrationSessionWorker = {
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

const WORKED: NativeChatTurnStatus = { startedAt: null, thinking: false, workedSeconds: 65 }

function build(
  messages: NativeChatMessage[],
  turnKeys: string[],
  completedByTurn: Record<string, NativeChatTurnStatus> = {},
  workers: OrchestrationSessionWorker[] = []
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
    workers,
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

  it('tells which turns the view hid, for the live activity line', () => {
    const slots = build([mail('m1'), row('p1', 'user', 'Hi')], ['m1', 'p1'])
    const hidden = nativeChatMyConversationSlots(slots).hiddenTurnKeys
    expect(hidden.has('m1')).toBe(true)
    expect(hidden.has('p1')).toBe(false)
  })

  it("hides a live coordination turn whose mail opener a fold moved into the earlier turn's slot", () => {
    const slots = build(
      [
        row('p1', 'user', 'Hi'),
        row('s1', 'assistant', '', { agentStart: true }),
        mail('m2'),
        row('a1', 'assistant', 'Working on it.')
      ],
      ['p1', 'p1', 'm2', 'm2']
    )
    const fold = slots.find((slot) => slot.kind === 'message' && slot.updates !== undefined)
    expect(fold?.kind === 'message' && fold.updates?.map((update) => update.id)).toEqual([
      's1',
      'm2'
    ])
    expect(nativeChatMyConversationSlots(slots).hiddenTurnKeys.has('m2')).toBe(true)
  })

  it("hides a coordination turn whose mail opener follows other mail inside the earlier turn's fold", () => {
    const slots = build(
      [
        row('p1', 'user', 'Hi'),
        mail('m1'),
        mail('m2'),
        row('a1', 'assistant', 'NO_REPLY'),
        row('p2', 'user', 'Ok')
      ],
      ['p1', 'p1', 'm2', 'm2', 'p2']
    )
    const hidden = nativeChatMyConversationSlots(slots).hiddenTurnKeys
    expect(hidden.has('m2')).toBe(true)
    expect(hidden.has('p2')).toBe(false)
  })

  it("keeps the next turn when mail folded within a person's turn is followed by a turn no person or coordination opened", () => {
    const tool = (id: string): NativeChatMessage =>
      row(id, 'assistant', '', {
        blocks: [{ type: 'tool-call', name: 'Bash', input: { command: 'ls' } }]
      })
    const slots = build(
      [
        row('p1', 'user', 'Hi'),
        mail('m1'),
        mail('m2'),
        tool('t1'),
        row('c2', 'assistant', 'Working on it.')
      ],
      ['p1', 'p1', 'p1', 'c', 'c']
    )
    const fold = slots.find((slot) => slot.kind === 'message' && slot.updates !== undefined)
    expect(fold?.kind === 'message' && fold.updateTurnKeys).toEqual(['p1', 'p1'])
    const result = nativeChatMyConversationSlots(slots)
    expect(result.hiddenTurnKeys.has('c')).toBe(false)
    expect(ids(result.slots)).toContain('t1')

    // The fold's head is not coordination, and the mail after it is still in the person's turn.
    const afterStart = build(
      [
        row('p1', 'user', 'Hi'),
        row('s1', 'assistant', '', { agentStart: true }),
        mail('m1'),
        tool('t1'),
        row('c2', 'assistant', 'Working on it.')
      ],
      ['p1', 'p1', 'p1', 'c', 'c']
    )
    const started = nativeChatMyConversationSlots(afterStart)
    expect(started.hiddenTurnKeys.has('c')).toBe(false)
    expect(ids(started.slots)).toContain('t1')
  })

  it("keeps a provider-opened turn's tool when a later turn's mail folds behind its worker start", () => {
    const tool = (id: string): NativeChatMessage =>
      row(id, 'assistant', '', {
        blocks: [{ type: 'tool-call', name: 'Bash', input: { command: 'ls' } }]
      })
    const slots = build(
      [
        row('p1', 'user', 'Hi'),
        tool('t1'),
        row('s1', 'assistant', '', { agentStart: true }),
        mail('m2'),
        row('a2', 'assistant', 'Working on it.')
      ],
      ['p1', 'c', 'c', 'm2', 'm2']
    )
    const fold = slots.find((slot) => slot.kind === 'message' && slot.updates !== undefined)
    expect(fold?.kind === 'message' && fold.updateTurnKeys).toEqual(['c', 'm2'])
    const result = nativeChatMyConversationSlots(slots)
    expect(result.hiddenTurnKeys.has('c')).toBe(false)
    expect(result.hiddenTurnKeys.has('m2')).toBe(true)
    expect(ids(result.slots)).toContain('t1')
  })

  it("keeps a failed worker's report in a hidden turn and inside a person's turn", () => {
    const report = mail('m9', 'Relay', 'd-fail')
    const hiddenTurn = build(
      [mail('m1'), report, row('a1', 'assistant', 'NO_REPLY')],
      ['m1', 'm1', 'm1'],
      {},
      [FAILED_WORKER]
    )
    expect(ids(hiddenTurn)).toContain('m9')
    expect(ids(nativeChatMyConversationSlots(hiddenTurn).slots)).not.toContain('m9')
    expect(
      ids(nativeChatMyConversationSlots(hiddenTurn, undefined, [FAILED_WORKER]).slots)
    ).toContain('m9')

    const personTurn = build(
      [row('p1', 'user', 'Check the sync.'), report, row('a2', 'assistant', 'It failed.')],
      ['p1', 'p1', 'p1'],
      {},
      [FAILED_WORKER]
    )
    expect(ids(nativeChatMyConversationSlots(personTurn).slots)).not.toContain('m9')
    expect(
      ids(nativeChatMyConversationSlots(personTurn, undefined, [FAILED_WORKER]).slots)
    ).toContain('m9')
  })

  it('keeps a connector-thread run folded behind another update, in a hidden turn and in a person turn', () => {
    const hiddenTurn = build(
      [mail('m1'), connectorRun('run1'), row('p1', 'user', 'Thanks')],
      ['m1', 'm1', 'p1']
    )
    const fold = hiddenTurn.find((slot) => slot.kind === 'message' && slot.updates !== undefined)
    expect(fold?.kind === 'message' && fold.message.id).toBe('m1')
    expect(ids(nativeChatMyConversationSlots(hiddenTurn).slots)).toContain('m1')

    const personTurn = build(
      [
        row('p1', 'user', 'Ping me'),
        mail('m1'),
        connectorRun('run1'),
        row('a1', 'assistant', 'Done.')
      ],
      ['p1', 'p1', 'p1', 'p1']
    )
    expect(ids(nativeChatMyConversationSlots(personTurn).slots)).toContain('m1')

    // Without the connector run, the same fold is coordination noise and leaves.
    const plain = build(
      [row('p1', 'user', 'Ping me'), mail('m1'), mail('m2'), row('a1', 'assistant', 'Done.')],
      ['p1', 'p1', 'p1', 'p1']
    )
    expect(ids(nativeChatMyConversationSlots(plain).slots)).not.toContain('m1')
  })
})
