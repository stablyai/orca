import { expect, it } from 'vitest'
import type { BotItemNoteView } from '#shared/bots/items/bot-item-note'
import type { NativeChatMessage } from '#shared/native-chat/native-chat-types'
import { mobileBotUpdateGroups } from './mobile-bot-update-groups'
import {
  foldBotTurnNotes,
  orderBotTurnAsks,
  quietItemMailCompletionIds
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
      senders: [{ party: { address: 'orca:items' }, name: 'Items' }],
      orchestration: {
        message: 'mail-notice',
        mailbox: 's',
        dispatchId: null,
        messages: [{ messageId: `msg_item_${id}`, runId: 'r', from: 'orca:items' }]
      }
    }
  })

const askNote: BotItemNoteView = {
  noteId: 'w10',
  by: 'bot',
  entries: [
    {
      uid: 'i1',
      number: 1,
      title: 'PR comment cleanup',
      status: 'needs_you',
      event: 'commented',
      text: 'Should I update the earlier comment?',
      question: { id: 'e10', text: 'Should I update the earlier comment?' }
    },
    {
      uid: 'i1',
      number: 1,
      title: 'PR comment cleanup',
      status: 'needs_you',
      event: 'status',
      from: 'working',
      to: 'needs_you'
    }
  ]
}

const statusNote = (
  noteId: string,
  uid: string,
  from: BotItemNoteView['entries'][number]['status'],
  to: BotItemNoteView['entries'][number]['status']
): BotItemNoteView => ({
  noteId,
  by: 'bot',
  entries: [{ uid, number: 1, title: 'PR comment cleanup', status: to, event: 'status', from, to }]
})

it('moves a bot ask card after its turn prose without crossing item mail or losing identity', () => {
  const ask = msg('n1', 'system', { botItemNote: askNote })
  const rows = [
    msg('u1', 'user', { blocks: [{ type: 'text', text: 'Clean up the note?' }] }),
    msg('t1', 'assistant', {
      blocks: [{ type: 'tool-call', callId: 'c1', name: 'shell', input: {} }]
    }),
    ask,
    msg('a1', 'assistant', { blocks: [{ type: 'text', text: 'I put that question on an item.' }] }),
    msg('q1', 'assistant', { blocks: [{ type: 'text', text: 'NO_REPLY' }] }),
    itemMail('m1'),
    msg('a2', 'assistant', { blocks: [{ type: 'text', text: 'Later turn reply' }] })
  ]
  const turnKeys = ['u1', 'u1', 'u1', 'u1', 'u1', 'u1', 'u1']
  const ordered = orderBotTurnAsks(rows, turnKeys)
  expect(ordered.rows.map((row) => row.id)).toEqual(['u1', 't1', 'a1', 'n1', 'q1', 'm1', 'a2'])
  expect(ordered.rows[3]).toBe(ask)
  expect(ordered.turnKeys).toEqual(turnKeys)
})

it('does not merge a post-item-mail done note backwards into an earlier ask card', () => {
  const rows = [
    msg('u1', 'user', { blocks: [{ type: 'text', text: 'Clean up?' }] }),
    msg('n1', 'system', { botItemNote: askNote }),
    msg('a1', 'assistant', { blocks: [{ type: 'text', text: 'Asked you on the item.' }] }),
    itemMail('m1'),
    msg('n2', 'system', { botItemNote: statusNote('w11', 'i1', 'needs_you', 'working') }),
    msg('n3', 'system', { botItemNote: statusNote('w12', 'i1', 'working', 'done') })
  ]
  const sharedKeys = rows.map(() => 'u1')
  const folded = foldBotTurnNotes(rows, sharedKeys)
  expect(folded[1]!.botItemNote?.entries.map((e) => e.status)).toEqual(['needs_you', 'needs_you'])
  expect(folded[4]!.botItemNote?.entries.map((e) => e.status)).toEqual(['working', 'done'])
  expect(folded[5]!.botItemNote).toBeUndefined()
})

it('marks only real done/canceled notes in settled quiet turns as completion receipts', () => {
  const rows = [
    msg('u1', 'user', { blocks: [{ type: 'text', text: 'Clean up?' }] }),
    msg('n_ask', 'system', { botItemNote: askNote }),
    itemMail('m1'),
    msg('n_done', 'system', { botItemNote: statusNote('w2', 'i1', 'needs_you', 'done') }),
    msg('n_canceled', 'system', { botItemNote: statusNote('w3', 'i2', 'working', 'canceled') }),
    msg('n_working', 'system', { botItemNote: statusNote('w4', 'i3', 'needs_you', 'working') }),
    msg('n_reopened', 'system', {
      botItemNote: {
        noteId: 'w5',
        by: 'bot',
        entries: [
          {
            uid: 'i4',
            number: 4,
            title: 'Reopened',
            status: 'done',
            event: 'status',
            from: 'working',
            to: 'done'
          },
          {
            uid: 'i4',
            number: 4,
            title: 'Reopened',
            status: 'working',
            event: 'status',
            from: 'done',
            to: 'working'
          }
        ]
      }
    }),
    msg('n_comment', 'system', {
      botItemNote: {
        noteId: 'w6',
        by: 'bot',
        entries: [
          {
            uid: 'i5',
            number: 5,
            title: 'Comment only',
            status: 'working',
            event: 'commented',
            text: 'Still checking'
          }
        ]
      }
    }),
    msg('n_loud', 'system', { botItemNote: statusNote('w7', 'i6', 'working', 'done') })
  ]
  const turnKeys = ['u1', 'u1', 'm1', 'm1', 'm1', 'm1', 'm1', 'm1', 't_loud']
  const ids = quietItemMailCompletionIds(rows, turnKeys, new Set(['m1']), false)
  expect([...ids]).toEqual(['n_done', 'n_canceled'])
  expect([...quietItemMailCompletionIds(rows, turnKeys, new Set(), false)]).toEqual([])
})

it('keeps quiet completion receipt rows out of collapsed update groups', () => {
  const rows = [
    msg('n_done', 'system', { botItemNote: statusNote('w1', 'i1', 'needs_you', 'done') }),
    msg('n_a', 'system', { botItemNote: statusNote('w2', 'i2', 'planned', 'working') }),
    msg('n_b', 'system', { botItemNote: statusNote('w3', 'i3', 'planned', 'working') }),
    msg('n_c', 'system', { botItemNote: statusNote('w4', 'i4', 'planned', 'working') }),
    msg('n_d', 'system', { botItemNote: statusNote('w5', 'i5', 'planned', 'working') })
  ]
  const stub = () => ({
    turnStatus: null,
    hasReceipt: false,
    workRun: undefined,
    joinsWorkRun: false,
    foldedAway: false
  })
  const without = mobileBotUpdateGroups(rows, stub as never, null, [], undefined)
  expect(without.has('n_done')).toBe(true)
  const kept = mobileBotUpdateGroups(rows, stub as never, null, [], undefined, new Set(['n_done']))
  expect(kept.has('n_done')).toBe(false)
})
