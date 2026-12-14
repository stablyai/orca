import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { WeixinMessage } from './weixin-api-types'
import { WEIXIN_SESSION_PAUSE_MS, WeixinPollerManager } from './weixin-poller'
import { WeixinStateStore } from './weixin-state-store'

const ACCOUNT = 'ilink-1'
const TOKEN = 'fake-ilink-bot-token-0123456789'

describe('WeixinPollerManager', () => {
  const dirs: string[] = []

  afterEach(async () => {
    for (const dir of dirs.splice(0)) {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  function stateStore(): WeixinStateStore {
    const dir = mkdtempSync(join(tmpdir(), 'weixin-poller-'))
    dirs.push(dir)
    return new WeixinStateStore(join(dir, 'state.json'), { persistDebounceMs: 0 })
  }

  const waitFor = (check: () => boolean): Promise<void> =>
    vi.waitFor(() => {
      if (!check()) {
        throw new Error('not yet')
      }
    })

  it('polls from the saved cursor and keeps it when a batch handler fails', async () => {
    const { FakeWeixinServer } = await import('./__tests__/fake-weixin-server')
    const fake = new FakeWeixinServer()
    const baseUrl = await fake.start()
    const store = stateStore()
    const handled: number[][] = []
    let failNext = true
    const manager = new WeixinPollerManager({
      stateStore: store,
      clientOptions: { baseUrl, allowLoopbackBase: true },
      baseBackoffMs: 5,
      maxBackoffMs: 20,
      onMessages: async (_target, messages) => {
        if (failNext) {
          failNext = false
          throw new Error('handler failed')
        }
        handled.push(messages.map((m) => m.message_id ?? -1))
      }
    })
    try {
      const update: WeixinMessage = { message_id: 11 }
      fake.queueUpdates([update], 'cursor-1')
      manager.startAccount({ ilinkBotId: ACCOUNT, botId: 'bot-1', botToken: TOKEN, baseUrl })
      await waitFor(() => handled.length === 1)
      expect(handled).toEqual([[11]])
      // The failed attempt never advanced the cursor, so the same batch is polled again.
      const cursors = fake.cursorsReceived()
      expect(cursors.filter((c) => c === '')).toHaveLength(2)
      expect(store.getCursor(ACCOUNT)).toBe('cursor-1')
      await manager.stopAccount(ACCOUNT)
    } finally {
      await fake.close()
      await manager.stopAll()
    }
  })

  it('pauses the account for an hour on ret -14 instead of hammering the API', async () => {
    const { FakeWeixinServer } = await import('./__tests__/fake-weixin-server')
    const fake = new FakeWeixinServer()
    const baseUrl = await fake.start()
    const store = stateStore()
    const now = 1_700_000_000_000
    const manager = new WeixinPollerManager({
      stateStore: store,
      clientOptions: { baseUrl, allowLoopbackBase: true },
      baseBackoffMs: 5,
      maxBackoffMs: 20,
      now: () => now,
      onMessages: async () => undefined
    })
    try {
      fake.failNext('getupdates', { kind: 'json', ret: -14 })
      manager.startAccount({ ilinkBotId: ACCOUNT, botId: 'bot-1', botToken: TOKEN, baseUrl })
      await waitFor(() => manager.getState(ACCOUNT) === 'session_paused')
      expect(store.getSessionPausedUntil(ACCOUNT)).toBe(now + WEIXIN_SESSION_PAUSE_MS)
      const calls = fake.recordedCalls().length
      expect(manager.getDiagnostics(ACCOUNT).apiErrors[0]).toMatchObject({
        kind: 'session_paused',
        ret: -14
      })
      expect(calls).toBeGreaterThan(0)
      await manager.stopAccount(ACCOUNT)
      expect(manager.getDiagnostics(ACCOUNT).pollState).toBe('disconnected')
    } finally {
      await fake.close()
      await manager.stopAll()
    }
  })

  it('stops an in-flight long poll when the account is disconnected', async () => {
    const { FakeWeixinServer } = await import('./__tests__/fake-weixin-server')
    const fake = new FakeWeixinServer()
    const baseUrl = await fake.start()
    const store = stateStore()
    const manager = new WeixinPollerManager({
      stateStore: store,
      clientOptions: { baseUrl, allowLoopbackBase: true },
      onMessages: async () => undefined
    })
    try {
      manager.startAccount({ ilinkBotId: ACCOUNT, botId: 'bot-1', botToken: TOKEN, baseUrl })
      await waitFor(() => manager.getState(ACCOUNT) === 'connected')
      const polls = () => fake.recordedCalls().filter((c) => c.path.endsWith('getupdates')).length
      expect(polls()).toBeGreaterThan(0)
      await manager.stopAccount(ACCOUNT)
      expect(manager.getState(ACCOUNT)).toBe('disconnected')
      const settled = polls()
      // ast-grep-ignore: test-no-real-time-wait -- proving a stopped poller makes no new call needs a quiet window
      await new Promise((resolve) => setTimeout(resolve, 60))
      expect(polls()).toBe(settled)
      expect(manager.getState(ACCOUNT)).toBe('disconnected')
    } finally {
      await fake.close()
      await manager.stopAll()
    }
  })
})
