import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { LARK_SEEN_MESSAGE_TTL_MS, LarkStateStore } from './lark-state-store'

describe('LarkStateStore', () => {
  const stores: LarkStateStore[] = []

  afterEach(() => {
    for (const store of stores.splice(0)) {
      store.close()
    }
  })

  function makeStore(): LarkStateStore {
    const store = new LarkStateStore(':memory:')
    stores.push(store)
    return store
  }

  it('deduplicates message_id per appId within the 7-day TTL and accepts after expiry', () => {
    const store = makeStore()
    const t0 = 1_700_000_000_000

    expect(store.getLastInboundMessageAt('cli_a1b2c3d4e5f60001')).toBeUndefined()
    expect(store.markMessageSeen('cli_a1b2c3d4e5f60001', 'om_1', t0)).toBe(true)
    expect(store.getLastInboundMessageAt('cli_a1b2c3d4e5f60001')).toBe(t0)
    expect(store.markMessageSeen('cli_a1b2c3d4e5f60001', 'om_1', t0 + 5_000)).toBe(false)
    // Different app sees the same message id independently.
    expect(store.markMessageSeen('cli_a1b2c3d4e5f60002', 'om_1', t0 + 5_000)).toBe(true)
    expect(store.getLastInboundMessageAt('cli_a1b2c3d4e5f60001')).toBe(t0)
    expect(store.getLastInboundMessageAt('cli_a1b2c3d4e5f60002')).toBe(t0 + 5_000)
    // Past 7-day TTL, same message id is accepted again.
    expect(
      store.markMessageSeen('cli_a1b2c3d4e5f60001', 'om_1', t0 + LARK_SEEN_MESSAGE_TTL_MS + 1)
    ).toBe(true)
    expect(store.getLastInboundMessageAt('cli_a1b2c3d4e5f60001')).toBe(
      t0 + LARK_SEEN_MESSAGE_TTL_MS + 1
    )
  })

  it('resolves Stop by quoted root even when the native topic was recorded first', () => {
    const store = makeStore()
    const root = { appId: 'cli_a', rootMessageId: 'om_root', chatId: 'oc_group', botId: 'bot' }
    store.upsertThread({ ...root, threadId: 'omt_native' })
    store.upsertThread({ ...root, threadId: 'om_root', quoteReply: true })
    expect(store.findThread('cli_a', { rootMessageId: 'om_root' })?.threadId).toBe('om_root')
    expect(
      store.findThread('cli_a', { threadId: 'omt_native', rootMessageId: 'om_root' })?.threadId
    ).toBe('omt_native')
  })

  it('stores and looks up threads by threadId or rootMessageId and tracks seen people', () => {
    const store = makeStore()

    store.upsertThread({
      appId: 'cli_a1b2c3d4e5f60001',
      threadId: 'omt_1',
      rootMessageId: 'om_root_1',
      chatId: 'oc_group_1',
      botId: 'bot-scout',
      now: 100
    })

    expect(store.findThread('cli_a1b2c3d4e5f60001', { threadId: 'omt_1' })).toMatchObject({
      botId: 'bot-scout',
      rootMessageId: 'om_root_1'
    })
    expect(store.findThread('cli_a1b2c3d4e5f60001', { rootMessageId: 'om_root_1' })).toMatchObject({
      threadId: 'omt_1',
      botId: 'bot-scout'
    })
    expect(store.findThread('cli_a1b2c3d4e5f60002', { threadId: 'omt_1' })).toBeNull()

    store.recordSeenPerson('cli_a1b2c3d4e5f60001', 'ou_sam', 'Sam', 200)
    store.recordSeenPerson('cli_a1b2c3d4e5f60001', 'ou_sam', '', 300)
    expect(store.listSeenPeople('cli_a1b2c3d4e5f60001')).toEqual([
      { appId: 'cli_a1b2c3d4e5f60001', openId: 'ou_sam', name: 'Sam', lastSeenAt: 300 }
    ])
  })

  it('purges only the target app state on disconnect or bot deletion', () => {
    const store = makeStore()

    store.upsertThread({
      appId: 'cli_a1b2c3d4e5f60001',
      threadId: 'omt_1',
      rootMessageId: 'om_1',
      chatId: 'oc_1',
      botId: 'bot-scout'
    })
    store.upsertThread({
      appId: 'cli_a1b2c3d4e5f60002',
      threadId: 'omt_2',
      rootMessageId: 'om_2',
      chatId: 'oc_2',
      botId: 'bot-pip'
    })
    store.recordSeenPerson('cli_a1b2c3d4e5f60001', 'ou_1', 'Ada')
    store.recordSeenPerson('cli_a1b2c3d4e5f60002', 'ou_2', 'Lin')
    store.markMessageSeen('cli_a1b2c3d4e5f60001', 'om_m1')

    store.purgeApp('cli_a1b2c3d4e5f60001')

    expect(store.listThreadsForApp('cli_a1b2c3d4e5f60001')).toEqual([])
    expect(store.listSeenPeople('cli_a1b2c3d4e5f60001')).toEqual([])
    expect(store.markMessageSeen('cli_a1b2c3d4e5f60001', 'om_m1')).toBe(true)

    expect(store.listThreadsForApp('cli_a1b2c3d4e5f60002')).toHaveLength(1)
    expect(store.listSeenPeople('cli_a1b2c3d4e5f60002')).toHaveLength(1)
  })

  it('keeps a corrupt or newer-version state file as a backup instead of overwriting it', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'lark-state-'))
    try {
      const cases = [
        ['corrupt', '{"version":1,"threads":'],
        ['newer', '{"version":2,"threads":[],"seenPeople":[],"seenMessages":[],"future":true}']
      ] as const
      for (const [reason, content] of cases) {
        const filePath = join(dir, `${reason}.json`)
        await writeFile(filePath, content, 'utf8')
        const store = new LarkStateStore(filePath)
        stores.push(store)
        await store.load()
        expect(store.markMessageSeen('cli_a1b2c3d4e5f60001', 'om_1', 1_700_000_000_000)).toBe(true)
        await store.flush()
        expect(await readFile(`${filePath}.${reason}.bak`, 'utf8')).toBe(content)
        expect(JSON.parse(await readFile(filePath, 'utf8'))).toMatchObject({ version: 1 })
      }
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('writes nothing over a state file it could not read', async () => {
    // A directory at the path: the read fails with something other than "missing".
    const dir = await mkdtemp(join(tmpdir(), 'lark-state-'))
    try {
      const store = new LarkStateStore(dir)
      stores.push(store)
      await store.load()
      store.markMessageSeen('cli_a1b2c3d4e5f60001', 'om_1', 1_700_000_000_000)
      await store.flush()
      await expect(readFile(dir, 'utf8')).rejects.toMatchObject({ code: 'EISDIR' })
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('revokes queued changes on purge without affecting a replacement installation', async () => {
    const store = makeStore()
    const group = { appId: 'app', chatId: 'chat', installationId: 'old' }
    const pending = store.setGroupReplyMode(group, 'thread')
    store.purgeApp('app')
    const replacement = store.setGroupReplyMode({ ...group, installationId: 'new' }, 'thread')
    await expect(pending).rejects.toThrow()
    await replacement
    expect(store.prefersThread('app', 'chat', 'new')).toBe(true)
    expect(store.prefersThread('app', 'chat', 'old')).toBe(false)
  })

  it('keeps the last saved mode live after a failed snapshot write', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'lark-mode-'))
    try {
      const store = new LarkStateStore(join(dir, 'state.json'))
      await store.load()
      await store.setGroupReplyMode({ appId: 'app', chatId: 'chat' }, 'thread')
      await rm(dir, { recursive: true })
      await writeFile(dir, 'blocked')
      await expect(
        store.setGroupReplyMode({ appId: 'app', chatId: 'chat' }, 'quote')
      ).rejects.toThrow()
      expect(store.prefersThread('app', 'chat')).toBe(true)
      store.close()
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('persists threads, seen people, and message dedup across restarts', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'lark-state-'))
    const filePath = join(dir, 'lark-state.json')
    try {
      const first = new LarkStateStore(filePath)
      stores.push(first)
      await first.load()
      await first.setGroupReplyMode(
        { appId: 'cli_a1b2c3d4e5f60001', chatId: 'oc_2', installationId: 'original' },
        'thread'
      )
      first.upsertThread({
        appId: 'cli_a1b2c3d4e5f60001',
        threadId: 'omt_1',
        rootMessageId: 'om_root_1',
        chatId: 'oc_1',
        botId: 'bot-scout',
        now: 1_700_000_000_000
      })
      first.recordSeenPerson('cli_a1b2c3d4e5f60001', 'ou_maya', 'Maya Lin', 1_700_000_000_100)
      expect(first.markMessageSeen('cli_a1b2c3d4e5f60001', 'om_dup', 1_700_000_000_200)).toBe(true)
      await first.flush()

      const reopened = new LarkStateStore(filePath)
      stores.push(reopened)
      await reopened.load()
      expect(reopened.prefersThread('cli_a1b2c3d4e5f60001', 'oc_2', 'original')).toBe(true)
      expect(reopened.prefersThread('cli_a1b2c3d4e5f60001', 'oc_2', 'replacement')).toBe(false)
      expect(reopened.prefersThread('cli_a1b2c3d4e5f60001', 'oc_1')).toBe(false)
      expect(reopened.prefersThread('cli_a1b2c3d4e5f60002', 'oc_2')).toBe(false)
      expect(reopened.findThread('cli_a1b2c3d4e5f60001', { threadId: 'omt_1' })).toMatchObject({
        botId: 'bot-scout',
        rootMessageId: 'om_root_1'
      })
      expect(reopened.listSeenPeople('cli_a1b2c3d4e5f60001')).toEqual([
        {
          appId: 'cli_a1b2c3d4e5f60001',
          openId: 'ou_maya',
          name: 'Maya Lin',
          lastSeenAt: 1_700_000_000_100
        }
      ])
      expect(reopened.markMessageSeen('cli_a1b2c3d4e5f60001', 'om_dup', 1_700_000_001_000)).toBe(
        false
      )
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('persists the 100th accepted message and writes after a load that raced a mutation', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'lark-state-'))
    const filePath = join(dir, 'lark-state.json')
    try {
      const store = new LarkStateStore(filePath, { persistDebounceMs: 5 })
      stores.push(store)
      const loading = store.load()
      store.markMessageSeen('cli_a1b2c3d4e5f60001', 'om_early', 1_700_000_000_000)
      await loading
      for (let i = 1; i < 99; i += 1) {
        store.markMessageSeen('cli_a1b2c3d4e5f60001', `om_${i}`, 1_700_000_000_000)
      }
      await store.flush()
      await rm(filePath)
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
      store.markMessageSeen('cli_a1b2c3d4e5f60001', 'om_last', 1_700_000_000_000)
      vi.advanceTimersByTime(5)
      vi.useRealTimers()
      await store.flush()
      expect(await readFile(filePath, 'utf8')).toContain('om_last')
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('loads a pre-existing v1 state file without pendingStatusCards and tracks cards afterward', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'lark-state-old-'))
    const filePath = join(dir, 'lark-state.json')
    try {
      await writeFile(
        filePath,
        JSON.stringify({
          version: 1,
          threads: [
            {
              appId: 'cli_a1b2c3d4e5f60001',
              threadId: 'omt_old_1',
              rootMessageId: 'om_root_old_1',
              chatId: 'oc_group_old',
              botId: 'bot-scout',
              createdAt: 100,
              updatedAt: 200
            }
          ],
          seenPeople: [
            { appId: 'cli_a1b2c3d4e5f60001', openId: 'ou_old', name: 'Nora', lastSeenAt: 300 }
          ],
          seenMessages: [
            { appId: 'cli_a1b2c3d4e5f60001', messageId: 'om_seen_old', seenAt: 1_700_000_000_000 }
          ]
        }),
        'utf8'
      )

      const store = new LarkStateStore(filePath)
      stores.push(store)
      await store.load()

      expect(store.findThread('cli_a1b2c3d4e5f60001', { threadId: 'omt_old_1' })).toMatchObject({
        rootMessageId: 'om_root_old_1'
      })
      expect(store.listSeenPeople('cli_a1b2c3d4e5f60001')).toHaveLength(1)
      expect(store.markMessageSeen('cli_a1b2c3d4e5f60001', 'om_seen_old', 1_700_000_001_000)).toBe(
        false
      )
      expect(store.listPendingStatusCards('cli_a1b2c3d4e5f60001')).toEqual([])

      store.upsertPendingStatusCard({
        appId: 'cli_a1b2c3d4e5f60001',
        externalId: 'cli_a1b2c3d4e5f60001:oc_dm_old',
        messageId: 'om_card_1',
        deliveryIds: ['om_msg_1'],
        createdAt: 1_700_000_002_000
      })
      await store.flush()

      const reopened = new LarkStateStore(filePath)
      stores.push(reopened)
      await reopened.load()
      expect(reopened.listPendingStatusCards('cli_a1b2c3d4e5f60001')).toEqual([
        {
          appId: 'cli_a1b2c3d4e5f60001',
          externalId: 'cli_a1b2c3d4e5f60001:oc_dm_old',
          messageId: 'om_card_1',
          deliveryIds: ['om_msg_1'],
          createdAt: 1_700_000_002_000
        }
      ])
      expect(reopened.removePendingStatusCard('cli_a1b2c3d4e5f60001', 'om_card_1')).toBe(true)
      expect(reopened.removePendingStatusCard('cli_a1b2c3d4e5f60001', 'om_card_1')).toBe(false)
      // Downgrade: removing the last pending card omits the optional field while keeping version 1.
      await reopened.flush()
      const afterRemove: unknown = JSON.parse(await readFile(filePath, 'utf8'))
      expect(afterRemove).toMatchObject({ version: 1 })
      expect(afterRemove).not.toHaveProperty('pendingStatusCards')
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })
})
