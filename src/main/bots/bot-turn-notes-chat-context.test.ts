// A narrowed chat is told why once per setting; its own work still updates as the work changes.
import { expect, it } from 'vitest'
import { freshBotLists, botTurnListsUpdate } from './bot-turn-lists'
import { createBotTurnNotes } from './bot-turn-notes'
import type { BotActiveWorkSection } from './bot-active-work'

const work = (title: string): BotActiveWorkSection => ({
  text: `[Orca: the live work this chat is involved in]\n#1 in progress: "${title}"`,
  key: title
})

function notesWith(scope: 'own' | 'none', title: () => string) {
  return createBotTurnNotes({
    audience: () => ({ kind: 'owner' }),
    agent: () => undefined,
    recentChats: async () => null,
    activeWork: async () => work(title()),
    bot: () => ({ shares: [] }),
    routeIdleItems: () => undefined,
    chatContext: () => scope
  })
}

it('says why a chat was narrowed once, not whenever its own work changes', async () => {
  let title = 'First name'
  const notes = notesWith('own', () => title)
  const first = botTurnListsUpdate(freshBotLists(), (await notes.recentChats('bot', 'chat'))!)
  expect(first?.text).toContain('your owner set this chat to hear only')
  expect(first?.text).toContain('First name')

  title = 'Renamed'
  const second = botTurnListsUpdate(first!.next, (await notes.recentChats('bot', 'chat'))!)
  expect(second?.text).toContain('Renamed')
  expect(second?.text).not.toContain('your owner set this chat')

  const unchanged = botTurnListsUpdate(second!.next, (await notes.recentChats('bot', 'chat'))!)
  expect(unchanged).toBeNull()
})

it('says it once for none and sends no work', async () => {
  const notes = notesWith('none', () => 'Never shown')
  const first = botTurnListsUpdate(freshBotLists(), (await notes.recentChats('bot', 'chat'))!)
  expect(first?.text).toContain('your owner set this chat apart')
  expect(first?.text).not.toContain('Never shown')
  expect(botTurnListsUpdate(first!.next, (await notes.recentChats('bot', 'chat'))!)).toBeNull()
})
