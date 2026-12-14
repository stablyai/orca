import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { WEIXIN_SEEN_MESSAGE_TTL_MS, WeixinStateStore } from './weixin-state-store'

describe('WeixinStateStore', () => {
  const dirs: string[] = []

  afterEach(() => {
    for (const dir of dirs.splice(0)) {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  function store(options?: { persistDebounceMs?: number }): {
    store: WeixinStateStore
    path: string
  } {
    const dir = mkdtempSync(join(tmpdir(), 'weixin-state-'))
    dirs.push(dir)
    const path = join(dir, 'state.json')
    return { store: new WeixinStateStore(path, options), path }
  }

  it('keeps the get_updates_buf cursor and seen messages across a restart', async () => {
    const first = store({ persistDebounceMs: 0 })
    await first.store.load()
    await first.store.setCursor('ilink-1', 'cursor-after-batch-1')
    expect(await first.store.claimMessage('ilink-1', 'm:101')).toBe(true)
    await first.store.flush()

    const second = new WeixinStateStore(first.path)
    await second.load()
    expect(second.getCursor('ilink-1')).toBe('cursor-after-batch-1')
    expect(await second.claimMessage('ilink-1', 'm:101')).toBe(false)
    expect(await second.claimMessage('ilink-1', 'm:102')).toBe(true)
  })

  it('forgets a claim released after a failed handling, and ages claims out', async () => {
    const { store: s } = store({ persistDebounceMs: 0 })
    await s.load()
    const now = 1_700_000_000_000
    expect(await s.claimMessage('ilink-1', 'm:7', now)).toBe(true)
    await s.releaseMessage('ilink-1', 'm:7')
    expect(await s.claimMessage('ilink-1', 'm:7', now)).toBe(true)
    expect(await s.claimMessage('ilink-1', 'm:7', now + WEIXIN_SEEN_MESSAGE_TTL_MS + 1)).toBe(true)
  })

  it('binds reply contexts per conversation and drops them with the account', async () => {
    const { store: s } = store({ persistDebounceMs: 0 })
    await s.load()
    await s.bindReply('ilink-1', {
      externalId: 'weixin:ilink-1:wxid_owner',
      userId: 'wxid_owner',
      contextToken: 'ctx-1',
      boundAt: 1,
      messageId: 10
    })
    expect(s.getReplyBinding('ilink-1', 'weixin:ilink-1:wxid_owner')?.contextToken).toBe('ctx-1')
    await s.dropBindingsForUser('ilink-1', 'wxid_owner')
    expect(s.getReplyBinding('ilink-1', 'weixin:ilink-1:wxid_owner')).toBeNull()
    await s.bindReply('ilink-1', {
      externalId: 'weixin:ilink-1:wxid_owner',
      userId: 'wxid_owner',
      contextToken: 'ctx-2',
      boundAt: 2,
      messageId: 11
    })
    await s.purgeAccount('ilink-1')
    expect(s.getCursor('ilink-1')).toBe('')
    expect(s.getReplyBinding('ilink-1', 'weixin:ilink-1:wxid_owner')).toBeNull()
    expect(s.getSessionPausedUntil('ilink-1')).toBeNull()
  })

  it('keeps an unreadable state file instead of overwriting it', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'weixin-state-bad-'))
    dirs.push(dir)
    const path = join(dir, 'state.json')
    writeFileSync(path, '{ not json', 'utf8')
    const s = new WeixinStateStore(path)
    await s.load()
    expect(s.getCursor('ilink-1')).toBe('')
    expect(() => rmSync(`${path}.unreadable.bak`)).not.toThrow()
  })
})
