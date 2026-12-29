import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { botItemViewsFromRows, type BotItemViewDeps } from './bot-item-views'
import type { BotItemBotActor, BotItemOwnerActor } from './bot-items-input'
import { BotItemsStore } from './bot-items-store'

const NOW = 1_800_000_000_000
const AGENT: BotItemBotActor = { kind: 'bot', botId: 'bot-1', chatId: 'chat-1' }
const OWNER: BotItemOwnerActor = { kind: 'owner' }
const stores: BotItemsStore[] = []
const tempDirs: string[] = []
afterEach(() => {
  stores.splice(0).forEach((store) => store.dispose())
  tempDirs.splice(0).forEach((dir) => rmSync(dir, { recursive: true, force: true }))
})

const deps: BotItemViewDeps = {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the other reads are unused when links are empty.
  join: { automationsById: () => undefined } as unknown as BotItemViewDeps['join'],
  bots: () => [],
  owningChat: () => ({ id: 'chat-1', kind: 'home', title: null })
}

it('names who asked an open question after the item is handed on', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'orca-item-views-'))
  tempDirs.push(dir)
  const store = BotItemsStore.open(join(dir, 'bot-items.sqlite'))
  stores.push(store)
  const source = { kind: 'home', title: null } as const
  const { uid } = store.add(
    {
      ownerBotId: AGENT.botId,
      chatId: AGENT.chatId,
      source,
      title: 'Pick a hall',
      status: 'working',
      links: []
    },
    AGENT,
    NOW
  )
  store.set(uid, { status: 'needs_you', comment: 'Which hall?' }, AGENT, NOW + 1000)
  const next = { kind: 'bot', botId: 'next', name: 'Next', chatId: 'next-chat', source } as const
  store.reassign(uid, next, OWNER, { fromBotId: AGENT.botId }, NOW + 2000)
  const [view] = await botItemViewsFromRows(
    deps,
    [store.get(uid)!],
    store.viewRows([uid]),
    true,
    true
  )
  expect(view!.owner.botId).toBe('next')
  expect(view!.question?.asked).toEqual({ actor: AGENT, at: NOW + 1000 })
})
