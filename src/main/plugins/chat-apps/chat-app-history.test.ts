import { expect, it } from 'vitest'
import type { ChatIncoming } from '#shared/plugins/workers/plugin-chat-protocol'
import { readChatAppHistory } from './chat-app-history'

const said = (id: string, more: Partial<ChatIncoming> = {}): ChatIncoming => ({
  id,
  chat: { id: 'room', kind: 'group' },
  thread: 't1',
  sender: { id: 'maya' },
  text: id,
  addressed: 'nobody',
  forwarded: [],
  ...more
})
async function read(messages: ChatIncoming[], heard: ChatIncoming[], since = false) {
  const history = async () => ({ kind: 'done' as const, messages })
  const live = { can: ['history'], history }
  const got = await readChatAppHistory(live, said('now', { sentAt: 50 }), 'scout', { since, heard })
  return got?.map(({ id }) => id)
}

// Else words of a private chat reach a group, or what was said right before is lost.
it('joins what Orca heard with what was said in exactly this place, up to the message', async () => {
  const told = [
    said('a'),
    said('of a room', { chat: { id: 'other', kind: 'group' } }),
    said('of a thread', { thread: 't2' }),
    said('of none', { thread: undefined }),
    said('mine', { sender: { id: 'scout' } }),
    said('b'),
    said('b'),
    said('now'),
    said('later')
  ]
  expect(await read(told, [said('b'), said('c')])).toEqual(['a', 'mine', 'b', 'c'])
  expect(await read(told, [said('b'), said('c')], true)).toEqual(['b', 'c'])
  expect(await read([], [said('c')])).toEqual(['c'])
  const at = (sentAt: number) => said(`at ${sentAt}`, { sentAt })
  expect(await read([at(1), at(3), at(60)], [at(2)])).toEqual(['at 1', 'at 2', 'at 3'])
  const many = Array.from({ length: 25 }, (_, index) => at(index))
  expect(await read(many.slice(0, 20), many.slice(20))).toEqual(many.slice(5).map(({ id }) => id))
})
