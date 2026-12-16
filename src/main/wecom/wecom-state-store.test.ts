import { mkdir, readFile, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { flushWeComOnQuit } from './wecom-shutdown'
import { describe, expect, it } from 'vitest'
import { WeComStateStore } from './wecom-state-store'

const BOT = 'wecom-bot-0001'
const OTHER = 'wecom-bot-0002'

describe('WeComStateStore', () => {
  it('waits for a closing store before reading the replacement snapshot', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'wecom-switch-'))
    try {
      const path = join(dir, 'state.json')
      const old = new WeComStateStore(path)
      await old.load()
      old.markMessageSeen(BOT, 'old', 1000)
      const closing = old.close()
      const next = new WeComStateStore(path)
      await next.load()
      expect(next.hasSeenMessage(BOT, 'old', 1001)).toBe(true)
      await closing
      await next.close()
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('retries a failed final write at quit', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'wecom-retry-'))
    try {
      const path = join(dir, 'state.json')
      const store = new WeComStateStore(path)
      await store.load()
      store.markMessageSeen(BOT, 'pending', 1000)
      await mkdir(path)
      await store.close()
      await rm(path, { recursive: true })
      await flushWeComOnQuit()
      expect(JSON.parse(await readFile(path, 'utf8')).seenMessages).toEqual([
        { wecomBotId: BOT, msgid: 'pending', seenAt: 1000 }
      ])
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('persists fresh callbacks on immediate quit after moving a corrupt snapshot aside', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'wecom-state-'))
    try {
      const path = join(dir, 'state.json')
      await writeFile(path, '{broken')
      const store = new WeComStateStore(path)
      await store.load()
      store.markMessageSeen(BOT, 'first', 1000)
      await flushWeComOnQuit()
      const reopened = new WeComStateStore(path)
      await reopened.load()
      expect(reopened.hasSeenMessage(BOT, 'first', 1001)).toBe(true)
      await reopened.close()
    } finally {
      await rm(dir, { force: true, recursive: true })
    }
  })

  it('answers a callback once and forgets it after the dedupe window', () => {
    const store = new WeComStateStore(':memory:')
    const now = 1_000_000

    expect(store.markMessageSeen(BOT, 'msg-1', now)).toBe(true)
    expect(store.markMessageSeen(BOT, 'msg-1', now + 1_000)).toBe(false)
    // The same id on another bot is that bot's own message.
    expect(store.markMessageSeen(OTHER, 'msg-1', now)).toBe(true)
    expect(store.markMessageSeen(BOT, 'msg-1', now + 8 * 24 * 60 * 60 * 1_000)).toBe(true)
  })

  it('binds a reply to one message and drops it once answered', () => {
    const store = new WeComStateStore(':memory:')
    const externalId = `${BOT}:group:wr_group_0001`

    store.rememberReplyBinding({
      wecomBotId: BOT,
      externalId,
      deliveryId: 'msg-1',
      reqId: 'callback_msg-1',
      createdAt: 1
    })
    expect(store.getReplyBinding(externalId, 'msg-1')?.reqId).toBe('callback_msg-1')
    // A different conversation never resolves the same delivery id.
    expect(store.getReplyBinding(`${BOT}:group:wr_group_0002`, 'msg-1')).toBeNull()

    store.forgetReplyBinding(externalId, 'msg-1')
    expect(store.getReplyBinding(externalId, 'msg-1')).toBeNull()
  })

  it("purges one bot without touching another bot's dedupe trail", () => {
    const store = new WeComStateStore(':memory:')
    store.markMessageSeen(BOT, 'msg-1', 1_000)
    store.markMessageSeen(OTHER, 'msg-2', 1_000)
    store.rememberReplyBinding({
      wecomBotId: BOT,
      externalId: `${BOT}:single:zhangsan`,
      deliveryId: 'msg-1',
      reqId: 'callback_msg-1',
      createdAt: 1_000
    })

    store.purgeBot(BOT)

    expect(store.hasSeenMessage(BOT, 'msg-1', 1_000)).toBe(false)
    expect(store.hasSeenMessage(OTHER, 'msg-2', 1_000)).toBe(true)
    expect(store.getReplyBinding(`${BOT}:single:zhangsan`, 'msg-1')).toBeNull()
  })

  it('drops reply bindings older than the platform reply window', () => {
    const store = new WeComStateStore(':memory:')
    const dayMs = 24 * 60 * 60 * 1_000
    store.rememberReplyBinding({
      wecomBotId: BOT,
      externalId: `${BOT}:single:zhangsan`,
      deliveryId: 'msg-old',
      reqId: 'callback_old',
      createdAt: 0
    })

    store.pruneSeenMessages(dayMs + 1)

    expect(store.getReplyBinding(`${BOT}:single:zhangsan`, 'msg-old')).toBeNull()
  })
})
