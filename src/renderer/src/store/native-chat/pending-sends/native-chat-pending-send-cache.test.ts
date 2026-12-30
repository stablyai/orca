import { expect, it } from 'vitest'
import {
  prunePendingSends,
  rejectNativeChatPendingSend,
  type NativeChatPendingSend
} from '#shared/native-chat/transcript/pending-sends/native-chat-pending-sends'
import type { NativeChatMessage } from '#shared/native-chat/native-chat-types'
import {
  appendPendingSendCache,
  readPendingSendCache,
  writePendingSendCache
} from './native-chat-pending-send-cache'

const row = (id: string, role: 'user' | 'assistant', text: string): NativeChatMessage => ({
  id,
  role,
  blocks: [{ type: 'text', text }],
  timestamp: null,
  source: 'transcript'
})

function openChat(paneKey: string) {
  const scope = { paneKey, agent: 'codex' }
  const transcript = [row('before', 'assistant', 'hi')]
  return {
    ids: () => readPendingSendCache(scope).map(({ id }) => id),
    send: (id: string, text: string, state: Partial<NativeChatPendingSend> = {}) =>
      appendPendingSendCache(scope, {
        id,
        text,
        imagePaths: [`/${id}.png`],
        sentAt: 1,
        afterMessageId: 'before',
        ...state
      }),
    reject: (id: string) =>
      writePendingSendCache(scope, rejectNativeChatPendingSend(readPendingSendCache(scope), id)),
    arrives: (text: string) => {
      const id = `row ${transcript.length}`
      transcript.push(row(id, 'user', text), row(`${id} reply`, 'assistant', 'ok'))
      writePendingSendCache(scope, prunePendingSends(readPendingSendCache(scope), transcript))
    }
  }
}

it('keeps a rejected message when others are sent, and lets the others arrive', () => {
  const { ids, send, arrives } = openChat('rejected')
  const delivery = 'rejected'
  send('blue', 'look', { delivery })
  send('blue', 'look', { delivery })
  expect(ids()).toEqual(['blue'])
  send('red', 'look')
  send('next', 'and this')
  expect(ids()).toEqual(['blue', 'red', 'next'])

  // Agents can merge messages that waited into one row.
  arrives('look\nand this')
  expect(ids()).toEqual(['blue'])

  for (let i = 0; i < 9; i++) {
    send(`lost ${i}`, `lost ${i}`, { unanswered: { since: 1 } })
    send(`sent ${i}`, `sent ${i}`)
  }
  expect(ids().filter((id) => !id.startsWith('sent'))).toEqual([
    'blue',
    ...Array.from({ length: 9 }, (_, i) => `lost ${i}`)
  ])
  expect(ids().filter((id) => id.startsWith('sent'))).toHaveLength(8)

  // A card can take over after Enter, so a delivered message can be marked as failed too.
  send('red again', 'look', { delivery })
  arrives('look')
  expect(ids()).toContain('blue')
  expect(ids()).not.toContain('red again')
})

it('does not lose a newer message when an unconfirmed one is refused late', () => {
  const late = openChat('refused after the others')
  late.send('blue', 'look', { delivery: 'unconfirmed' })
  late.send('plain', 'look', { imagePaths: [] })
  late.send('red', 'look')
  late.reject('blue')
  late.arrives('look')
  late.reject('red')
  expect(late.ids()).toEqual(['red'])

  const early = openChat('refused before the others')
  early.send('blue', 'look', { delivery: 'unconfirmed' })
  early.reject('blue')
  early.send('plain', 'look', { imagePaths: [] })
  early.send('red', 'look')
  early.arrives('look')
  early.reject('red')
  expect(early.ids()).toEqual(['blue', 'red'])
})
