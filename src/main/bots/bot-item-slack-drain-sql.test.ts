import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { sanitizeSlackItemAskPayload } from '../connector-cloud/connector-slack-text'
import { GoneChats } from '../external-conversations/external-conversation-gone-chats'
import type { BotItemBotActor } from './bot-items-input'
import { BotItemsStore } from './bot-items-store'
import type { BotItemSlackOrigin } from './bot-item-slack-origin'

const BOT: BotItemBotActor = { kind: 'bot', botId: 'bot-1', chatId: 'chat-root-1' }
const THREAD_ID = 'T1:C1:1700.1:UBOT1'
const THREAD_URL = 'https://app.slack.com/client/T1/C1/thread/C1-1700.1'
const ORIGIN: BotItemSlackOrigin = {
  accountId: 'acct-1',
  hostId: 'host-1',
  botId: BOT.botId,
  rootChatId: BOT.chatId,
  source: 'slack',
  externalId: THREAD_ID
}

const dirs: string[] = []
const openStore = () => {
  const dir = mkdtempSync(join(tmpdir(), 'orca-drain-sql-'))
  dirs.push(dir)
  return BotItemsStore.open(join(dir, 'bots.db'), { slackIntentsEnabled: true })
}

const addNeedsYou = (store: BotItemsStore, title: string, slackOrigin: BotItemSlackOrigin) => {
  const item = store.add(
    {
      ownerBotId: BOT.botId,
      chatId: BOT.chatId,
      source: { kind: 'thread', title: '#eng' },
      title,
      status: 'working',
      links: [],
      startedIn: THREAD_URL,
      slackOrigin
    },
    BOT,
    1000
  )
  store.set(item.uid, { status: 'needs_you', comment: 'Need your decision' }, BOT, 1001)
  return item
}

afterEach(() => {
  for (const d of dirs.splice(0)) {
    rmSync(d, { recursive: true, force: true })
  }
})

describe('PR 8a: path sanitization, SQL drain queries, and unlink helpers', () => {
  it('sanitizes local paths across all modal fields and fails closed on option collision', () => {
    const clean = sanitizeSlackItemAskPayload({
      title: 'Fix /Users/alice/secret/app.ts',
      questionData: {
        text: 'Check /Users/alice/repo/a.ts [Image #1]',
        images: [{ path: '/Users/alice/img.png', name: 'img.png', bytes: 10 }],
        ask: {
          questions: [
            {
              prompt: 'Which file in /Users/alice/work?',
              recommended: 1,
              options: [
                { label: 'Keep /Users/alice/a.ts', detail: 'Edit C:\\Users\\alice\\a.ts' },
                { label: 'Rollback', detail: 'Revert /home/alice/b.ts' }
              ]
            }
          ]
        }
      }
    })
    expect(clean.ok).toBe(true)
    if (!clean.ok || clean.content.mode !== 'structured') {
      throw new Error('expected structured content')
    }
    expect(clean.title).not.toContain('/Users/alice')
    expect(clean.content.questions[0]!.prompt).not.toContain('/Users/alice')
    expect(clean.content.questions[0]!.options[0]!.label).not.toContain('/Users/alice')
    expect(clean.content.questions[0]!.options[0]!.detail).not.toContain('C:\\Users\\alice')
    expect(clean.content.questions[0]!.recommended).toBe(1)

    const collided = sanitizeSlackItemAskPayload({
      title: 'Pick target',
      questionData: {
        text: 'Pick one',
        ask: {
          questions: [
            {
              prompt: 'Target?',
              options: [{ label: '/Users/alice/app.ts' }, { label: '/Users/bob/app.ts' }]
            }
          ]
        }
      }
    })
    expect(collided).toEqual({ ok: false, reason: 'indistinguishable_options' })
  })

  it('paginates dirty/open intents by account/host, enforces CAS ack, and retires by binding', () => {
    const store = openStore()
    try {
      const a = addNeedsYou(store, 'Item A', ORIGIN)
      const b = addNeedsYou(store, 'Item B', { ...ORIGIN, accountId: 'acct-2' })
      const p1 = store.slackIntentsDirtyPage('acct-1', 'host-1', '', 0, 1)
      expect(p1.map((r) => r.itemUid)).toEqual([a.uid])
      expect(
        store.slackIntentsDirtyPage('acct-1', 'host-1', p1[0]!.itemUid, p1[0]!.cycle, 1)
      ).toEqual([])
      expect(store.slackIntentsOpen(10).map((r) => r.itemUid)).toEqual([a.uid, b.uid].sort())

      expect(store.ackSlackIntent(a.uid, p1[0]!.cycle, p1[0]!.revision + 1)).toBe(false)
      expect(store.ackSlackIntent(a.uid, p1[0]!.cycle, p1[0]!.revision)).toBe(true)
      expect(store.slackIntentsDirtyPage('acct-1', 'host-1', '', 0, 10)).toEqual([])

      expect(
        store.retireSlackIntents(
          { hostId: 'host-1', source: 'slack', externalId: THREAD_ID, botId: BOT.botId },
          'moved_on',
          2000
        )
      ).toBe(2)
      const afterA = store.slackIntentsForItem(a.uid)[0]!
      expect(afterA.state).toBe('terminal')
      expect(afterA.terminalReason).toBe('moved_on')
      expect(afterA.revision).toBe(p1[0]!.revision + 1)
    } finally {
      store.dispose()
    }
  })

  it('notifies onUnlinked when GoneChats releases a Slack conversation', () => {
    const dropped: { source: string; externalId: string; botId?: string }[] = []
    const gone = new GoneChats({
      store: {
        getRepos: () => [],
        getAllWorktreeMeta: () => ({}),
        getWorktreeMeta: () => undefined,
        setWorktreeMeta: () => undefined
      },
      released: () => undefined,
      onUnlinked: (d) => dropped.push(d)
    })
    gone.release({ source: 'slack', externalId: THREAD_ID })
    expect(dropped).toEqual([{ source: 'slack', externalId: THREAD_ID }])
  })
})
