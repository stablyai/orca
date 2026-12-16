import { it, expect } from 'vitest'
import { collectWeComLinks, hydrateWeComLinks } from './folder-workspace-wecom-links'

it('restores WeCom after a legacy rewrite without displacing a reassigned pane', () => {
  const link = {
    source: 'wecom',
    createdAt: 1,
    bot: { kind: 'bot', botId: 'b' },
    agent: 'codex',
    externalId: 'id:single:me',
    sessionId: 'session',
    paneKey: 'pane'
  } as const
  const snapshot = collectWeComLinks([{ id: 'home', externalConversations: [link] }])
  const older = { id: 'home', externalConversations: [] }
  expect(hydrateWeComLinks([older], snapshot)[0]?.externalConversations).toEqual([link])
  const taken = { ...link, source: 'telegram' as const }
  expect(
    hydrateWeComLinks([{ id: 'home', externalConversations: [taken] }], snapshot)[0]
      ?.externalConversations
  ).toEqual([taken])
})
