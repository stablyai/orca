import { expect, it } from 'vitest'
import { AGENT_SESSION_REPLY_BOUNDARY_FRAME } from '#shared/agent-session/journal/agent-session-reply-boundary'
import type { BotItemNoteView } from '#shared/bots/items/bot-item-note'
import type { NativeChatMessage } from '#shared/native-chat/native-chat-types'
import { mobileBotUpdateGroups } from './mobile-bot-update-groups'
import type { MobileNativeChatTurnRow } from './use-mobile-native-chat-row-props'
import {
  foldBotTurnNotes,
  orderBotTurnAsks,
  quietItemMailCompletions
} from './mobile-bot-item-note-turns'

const msg = (
  id: string,
  role: NativeChatMessage['role'],
  extra: Partial<NativeChatMessage> = {}
): NativeChatMessage => ({
  id,
  role,
  timestamp: 1,
  source: 'transcript',
  blocks: [],
  ...extra
})

const itemMail = (id: string): NativeChatMessage =>
  msg(id, 'user', {
    from: {
      kind: 'agent',
      senders: [
        {
          party: { address: 'orca:items', terminalHandle: null, orcaSessionId: null },
          name: 'Items'
        }
      ],
      orchestration: {
        message: 'mail-notice',
        mailbox: 's',
        dispatchId: null,
        messages: [{ messageId: `msg_item_${id}`, runId: 'r', from: 'orca:items' }]
      }
    }
  })

const otherAgentMail = (id: string): NativeChatMessage =>
  msg(id, 'user', {
    from: {
      kind: 'agent',
      senders: [
        {
          party: { address: 'dispatch:other', terminalHandle: null, orcaSessionId: null },
          name: 'OtherWorker'
        }
      ],
      orchestration: {
        message: 'mail-notice',
        mailbox: 's',
        dispatchId: 'other',
        messages: [{ messageId: `msg_${id}`, runId: 'r', from: 'dispatch:other' }]
      }
    }
  })

const askNote = (noteId: string, uid: string): BotItemNoteView => ({
  noteId,
  by: 'bot',
  entries: [
    {
      uid,
      number: 1,
      title: `Item ${uid}`,
      status: 'needs_you',
      event: 'commented',
      text: 'Update comment?',
      question: { id: `e_${uid}`, text: 'Update comment?' }
    },
    {
      uid,
      number: 1,
      title: `Item ${uid}`,
      status: 'needs_you',
      event: 'status',
      from: 'working',
      to: 'needs_you'
    }
  ]
})

const statusNote = (
  noteId: string,
  uid: string,
  from: BotItemNoteView['entries'][number]['status'],
  to: BotItemNoteView['entries'][number]['status']
): BotItemNoteView => ({
  noteId,
  by: 'bot',
  entries: [{ uid, number: 1, title: `Item ${uid}`, status: to, event: 'status', from, to }]
})

const entriesOf = (map: ReadonlyMap<string, ReadonlySet<string>>) =>
  [...map].map(([rowId, uids]) => [rowId, [...uids]])

it('orders waiting ask cards after same-segment prose and isolates post-mail closes', () => {
  const ask = msg('n1', 'system', { botItemNote: askNote('w10', 'i1') })
  const rows = [
    msg('u1', 'user', { blocks: [{ type: 'text', text: 'Clean up?' }] }),
    msg('t1', 'assistant', {
      blocks: [{ type: 'tool-call', callId: 'c1', name: 'shell', input: {} }]
    }),
    ask,
    msg('a1', 'assistant', { blocks: [{ type: 'text', text: 'Asked on the item.' }] }),
    msg('q1', 'assistant', { blocks: [{ type: 'text', text: 'NO_REPLY' }] }),
    itemMail('m1'),
    msg('n2', 'system', { botItemNote: statusNote('w11', 'i1', 'needs_you', 'working') }),
    msg('n3', 'system', { botItemNote: statusNote('w12', 'i1', 'working', 'done') })
  ]
  const sharedKeys = rows.map(() => 'u1')
  const folded = foldBotTurnNotes(rows, sharedKeys)
  expect(folded[2]!.botItemNote?.entries.map((e) => e.status)).toEqual(['needs_you', 'needs_you'])
  expect(folded[6]!.botItemNote?.entries.map((e) => e.status)).toEqual(['working', 'done'])
  expect(folded[7]!.botItemNote).toBeUndefined()

  const ordered = orderBotTurnAsks(folded, sharedKeys)
  expect(ordered.rows.map((row) => row.id)).toEqual([
    'u1',
    't1',
    'a1',
    'n1',
    'q1',
    'm1',
    'n2',
    'n3'
  ])
  expect(ordered.rows[3]).toBe(ask)
  expect(ordered.turnKeys).toEqual(sharedKeys)
})

it('emits one quiet receipt only for done on the same asked and mailed item', () => {
  // Unscoped mail -> done -> Finished ordinary reply: zero receipts.
  expect(
    entriesOf(
      quietItemMailCompletions(
        [
          msg('n_ask', 'system', { botItemNote: askNote('w1', 'i1') }),
          itemMail('m1'),
          msg('n_done', 'system', { botItemNote: statusNote('w2', 'i1', 'needs_you', 'done') }),
          msg('a_fin', 'assistant', { blocks: [{ type: 'text', text: 'Finished' }] })
        ],
        [undefined, undefined, undefined, undefined],
        new Set()
      )
    )
  ).toEqual([])

  // Canceled, unrelated i2, non-quiet, and duplicate second done: zero receipts.
  expect(
    entriesOf(
      quietItemMailCompletions(
        [
          msg('n_ask', 'system', { botItemNote: askNote('w1', 'i1') }),
          itemMail('m1'),
          msg('n_cancel', 'system', {
            botItemNote: statusNote('w2', 'i1', 'needs_you', 'canceled')
          }),
          msg('n_other', 'system', { botItemNote: statusNote('w3', 'i2', 'working', 'done') })
        ],
        ['u1', 'm1', 'm1', 'm1'],
        new Set(['m1'])
      )
    )
  ).toEqual([])

  // Earlier item mail in m1 must not credit a later quiet close in unrelated agent-mail turn m2.
  expect(
    entriesOf(
      quietItemMailCompletions(
        [
          msg('n_ask', 'system', { botItemNote: askNote('w1', 'i1') }),
          itemMail('m1'),
          msg('a_wait', 'assistant', { blocks: [{ type: 'text', text: 'Still waiting' }] }),
          otherAgentMail('m2'),
          msg('n_done', 'system', { botItemNote: statusNote('w2', 'i1', 'needs_you', 'done') }),
          msg('q2', 'assistant', { blocks: [{ type: 'text', text: 'NO_REPLY' }] })
        ],
        ['u1', 'm1', 'm1', 'm2', 'm2', 'm2'],
        new Set(['m2'])
      )
    )
  ).toEqual([])

  // Same quiet turn done(i1) + new ask(i2) emits once for i1 only, and ignores a later repeat done(i1).
  const mixed = msg('n_mixed', 'system', {
    botItemNote: {
      noteId: 'w2',
      by: 'bot',
      entries: [
        ...statusNote('w2', 'i1', 'needs_you', 'done').entries,
        ...askNote('w3', 'i2').entries
      ]
    }
  })
  const rows = [
    msg('n_ask', 'system', { botItemNote: askNote('w1', 'i1') }),
    itemMail('m1'),
    mixed,
    itemMail('m2'),
    msg('n_repeat', 'system', { botItemNote: statusNote('w4', 'i1', 'working', 'done') })
  ]
  const turnKeys = ['u1', 'm1', 'm1', 'm2', 'm2']
  expect(entriesOf(quietItemMailCompletions(rows, turnKeys, new Set(['m1', 'm2'])))).toEqual([
    ['n_mixed', ['i1']]
  ])
  expect(entriesOf(quietItemMailCompletions(rows, turnKeys, new Set()))).toEqual([])

  // Reply boundary splits note folding so a later done never merges before the wake-proof reset.
  const crossBoundary = [
    msg('n_ask', 'system', { botItemNote: askNote('w1', 'i1') }),
    itemMail('m1'),
    msg('n_work', 'system', { botItemNote: statusNote('w2', 'i1', 'needs_you', 'working') }),
    msg('b1', 'system', {
      blocks: [
        {
          type: 'text',
          text: '',
          providerFrame: {
            ...AGENT_SESSION_REPLY_BOUNDARY_FRAME,
            payload: { head: '', byteLength: 0, digest: '', truncated: false }
          }
        }
      ]
    }),
    msg('n_done', 'system', { botItemNote: statusNote('w3', 'i1', 'working', 'done') }),
    msg('q1', 'assistant', { blocks: [{ type: 'text', text: 'NO_REPLY' }] })
  ]
  const boundaryKeys = ['u1', 'm1', 'm1', 'm1', 'm1', 'm1']
  const boundaryFolded = foldBotTurnNotes(crossBoundary, boundaryKeys)
  expect(boundaryFolded[2]!.botItemNote?.entries.map((e) => e.status)).toEqual(['working'])
  expect(boundaryFolded[4]!.botItemNote?.entries.map((e) => e.status)).toEqual(['done'])
  expect(
    entriesOf(quietItemMailCompletions(boundaryFolded, boundaryKeys, new Set(['m1'])))
  ).toEqual([])
})

it('keeps quiet completion receipt rows out of collapsed update groups', () => {
  const rows = [
    msg('n_done', 'system', { botItemNote: statusNote('w1', 'i1', 'needs_you', 'done') }),
    msg('n_a', 'system', { botItemNote: statusNote('w2', 'i2', 'planned', 'working') }),
    msg('n_b', 'system', { botItemNote: statusNote('w3', 'i3', 'planned', 'working') }),
    msg('n_c', 'system', { botItemNote: statusNote('w4', 'i4', 'planned', 'working') }),
    msg('n_d', 'system', { botItemNote: statusNote('w5', 'i5', 'planned', 'working') })
  ]
  const stub = (): MobileNativeChatTurnRow => ({
    turnStatus: null,
    turnExpanded: false,
    activeTurnIsWorking: false,
    withoutMeta: false,
    trailingRun: false,
    mayStillGrow: false,
    reasoningIsLive: false,
    reasoningExpanded: false,
    onToggleReasoning: () => {},
    userMessageOpen: false,
    onToggleUserMessage: () => {},
    hasReceipt: false,
    workRun: undefined,
    joinsWorkRun: false,
    foldedAway: false
  })
  expect(mobileBotUpdateGroups(rows, stub, null, [], undefined).has('n_done')).toBe(true)
  const kept = mobileBotUpdateGroups(
    rows,
    stub,
    null,
    [],
    undefined,
    new Map([['n_done', new Set(['i1'])]])
  )
  expect(kept.has('n_done')).toBe(false)
})
