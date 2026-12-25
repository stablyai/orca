import { expect, it } from 'vitest'
import type { BotItemNoteEntry } from '../../../../../../src/shared/bots/items/bot-item-note'
import type { NativeChatMessage } from '../../../../../../src/shared/native-chat/native-chat-types'
import { mobileNativeChatTurnEffects } from './mobile-native-chat-turn-effects'

const row = (id: string, extra: Partial<NativeChatMessage> = {}): NativeChatMessage => ({
  id,
  role: 'system',
  blocks: [],
  timestamp: 1,
  source: 'transcript',
  ...extra
})
const reply = (id: string) =>
  row(id, { role: 'assistant', blocks: [{ type: 'text', text: 'Done.' }] })
const note = (id: string, entries: BotItemNoteEntry[]) =>
  row(id, { botItemNote: { noteId: id, by: 'bot', entries } })
const made = (uid: string): BotItemNoteEntry => ({
  uid,
  number: 1,
  title: uid,
  status: 'planned',
  event: 'made'
})
const asked = (uid: string): BotItemNoteEntry => ({
  uid,
  number: 1,
  title: uid,
  status: 'needs_you',
  event: 'commented',
  text: 'Ship it?',
  question: { id: 'q', text: 'Ship it?' }
})

it('hides a change only when a reply says it, and never a question', () => {
  const rows = [
    row('you', { role: 'user' }),
    note('items', [made('a')]),
    note('mixed', [asked('b'), made('c')]),
    note('ask', [asked('d')]),
    reply('answer'),
    note('late', [made('e')]),
    // The next turn hasn't finished, so nothing says its change yet.
    row('you-2', { role: 'user' }),
    note('live', [made('f')])
  ]
  const turns = ['1', '1', '1', '1', '1', undefined, '2', '2']
  const { hidden, places, byReply } = mobileNativeChatTurnEffects(rows, turns, new Set([4]))

  expect([...hidden].map((index) => rows[index]!.id)).toEqual(['items', 'late'])
  expect(places.get(2)).toBe('items')
  expect(byReply.get('answer')?.map((effect) => effect.id)).toEqual(['items', 'mixed', 'late'])
  expect(places.has(3)).toBe(false)
  expect(places.has(7)).toBe(false)
})

it('keeps a change on its own row when its reply can fold away', () => {
  const rows = [
    row('you', { role: 'user' }),
    note('items', [made('a')]),
    reply('answer'),
    row('failure', { blocks: [{ type: 'text', text: 'The model is overloaded.' }] })
  ]
  const { hidden, byReply } = mobileNativeChatTurnEffects(rows, ['1', '1', '1', '1'], new Set([2]))
  expect(hidden.size).toBe(0)
  expect(byReply.size).toBe(0)
})
