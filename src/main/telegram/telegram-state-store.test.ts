import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { TelegramRecentContext } from './telegram-recent-context'
import { TELEGRAM_SEEN_MESSAGE_TTL_MS, TelegramStateStore } from './telegram-state-store'

describe('TelegramStateStore & TelegramRecentContext', () => {
  const dirs: string[] = []

  afterEach(() => {
    for (const dir of dirs.splice(0)) {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  function makeStatePath(): string {
    const dir = mkdtempSync(join(tmpdir(), 'telegram-state-'))
    dirs.push(dir)
    return join(dir, 'state.json')
  }

  it('persists offsets, threads, seen people, prunes expired seenMessages, migrates chats, and purges on remove', async () => {
    const filePath = makeStatePath()
    const store = new TelegramStateStore(filePath)
    await store.load()

    await store.setOffset('100001001', 42)
    await store.setOffset('100001001', 30) // monotonic — ignores smaller offset
    expect(store.getOffset('100001001')).toBe(42)

    const t0 = 1_700_000_000_000
    expect(await store.claimMessage('100001001', 'u:1', t0)).toBe(true)
    expect(await store.claimMessage('100001001', 'u:1', t0 + 1000)).toBe(false)
    // After 7-day TTL, old key is pruned and can be claimed again.
    expect(
      await store.claimMessage('100001001', 'u:1', t0 + TELEGRAM_SEEN_MESSAGE_TTL_MS + 1)
    ).toBe(true)

    await store.recordPerson('100001001', {
      userId: '500001',
      name: 'Maya Lin',
      username: 'mayalin'
    })
    await store.recordGroupChat('100001001', -1001)
    await store.bindThread('100001001', {
      conversationId: 'telegram:100001001:-1001:chain:77',
      botId: 'bot-scout',
      chatId: -1001,
      kind: 'chain',
      rootMessageId: 77,
      messageIds: [77, 78],
      updatedAt: t0
    })

    const migrated = await store.migrateChat('100001001', -1001, -100200300)
    expect(migrated).toEqual([
      {
        oldConversationId: 'telegram:100001001:-1001:chain:77',
        newConversationId: 'telegram:100001001:-100200300:chain:77'
      }
    ])

    await store.flush()
    const reloaded = new TelegramStateStore(filePath)
    await reloaded.load()
    expect(reloaded.getOffset('100001001')).toBe(42)
    expect(reloaded.findThreadByReply('100001001', -100200300, 78)?.conversationId).toBe(
      'telegram:100001001:-100200300:chain:77'
    )
    expect(reloaded.listPeople('100001001')[0]?.name).toBe('Maya Lin')
    expect(reloaded.listGroupChats('100001001')).toEqual([-100200300])

    await reloaded.purgeBot('100001001')
    await reloaded.flush()
    expect(reloaded.getOffset('100001001')).toBe(0)
    expect(reloaded.listPeople('100001001')).toEqual([])
  })

  it('auto-loads before writing so existing bots are preserved and backs up newer versions', async () => {
    const filePath = makeStatePath()
    const first = new TelegramStateStore(filePath)
    await first.setOffset('100001001', 500)
    await first.setOffset('100002002', 900)
    await first.flush()

    // Write on a fresh store WITHOUT calling load() first.
    const second = new TelegramStateStore(filePath)
    await second.setOffset('100001001', 510)
    await second.flush()
    expect(second.getOffset('100001001')).toBe(510)
    expect(second.getOffset('100002002')).toBe(900)

    // Unknown future version is moved aside instead of silently wiped.
    const futureRaw = JSON.stringify({ version: 99, bots: { '100001001': { updateOffset: 999 } } })
    writeFileSync(filePath, futureRaw, 'utf8')
    const third = new TelegramStateStore(filePath)
    await third.load()
    expect(third.getOffset('100001001')).toBe(0)
    expect(existsSync(`${filePath}.v99.bak`)).toBe(true)
    expect(readFileSync(`${filePath}.v99.bak`, 'utf8')).toBe(futureRaw)
  })

  it('never overwrites a state file it could not read or back up, and retries a failed save', async () => {
    // Unreadable (not missing): the path is a directory.
    const unreadable = makeStatePath()
    mkdirSync(unreadable)
    const blocked = new TelegramStateStore(unreadable)
    await expect(blocked.setOffset('100001001', 7)).rejects.toThrow()
    rmSync(unreadable, { recursive: true })
    await blocked.setOffset('100001001', 7)
    expect(blocked.getOffset('100001001')).toBe(7)

    // Backup target is taken, so the newer-version file must stay untouched.
    const filePath = makeStatePath()
    const futureRaw = JSON.stringify({ version: 99, bots: {} })
    writeFileSync(filePath, futureRaw, 'utf8')
    mkdirSync(join(`${filePath}.v99.bak`, 'occupied'), { recursive: true })
    const noBackup = new TelegramStateStore(filePath)
    await expect(noBackup.setOffset('100001001', 7)).rejects.toThrow()
    await noBackup.flush()
    expect(readFileSync(filePath, 'utf8')).toBe(futureRaw)

    // A save that failed is written by the next flush without another change.
    const parent = join(makeStatePath(), '..', 'parent')
    const retried = new TelegramStateStore(join(parent, 'state.json'), {
      persistDebounceMs: 60_000
    })
    await retried.setOffset('100001001', 9)
    writeFileSync(parent, 'in the way', 'utf8')
    await expect(retried.flush()).rejects.toThrow()
    rmSync(parent)
    await retried.flush()
    expect(readFileSync(join(parent, 'state.json'), 'utf8')).toContain('"updateOffset":9')
  })

  it('bounds TelegramRecentContext to 20 messages per ring and LRU-evicts past maxRings', () => {
    const ctx = new TelegramRecentContext({ maxMessages: 3, maxRings: 2 })
    for (let i = 1; i <= 5; i += 1) {
      ctx.push('100001001', -10, 0, {
        messageId: i,
        senderId: '500001',
        senderName: 'Maya Lin',
        text: `msg ${i}`,
        timestampSec: 1700000000 + i
      })
    }
    expect(ctx.readExcluding('100001001', -10, 0, 5)).toEqual([
      {
        messageId: 3,
        previousIds: [1, 2],
        senderId: '500001',
        senderName: 'Maya Lin',
        text: 'msg 3',
        timestampSec: 1700000003
      },
      {
        messageId: 4,
        previousIds: [2, 3],
        senderId: '500001',
        senderName: 'Maya Lin',
        text: 'msg 4',
        timestampSec: 1700000004
      }
    ])

    ctx.push('100001001', -20, 0, {
      messageId: 1,
      senderId: '600001',
      senderName: 'Daniel Cho',
      text: 'b',
      timestampSec: 2
    })
    ctx.push('100001001', -30, 0, {
      messageId: 1,
      senderId: '700001',
      senderName: 'Priya Nair',
      text: 'c',
      timestampSec: 3
    })
    expect(ctx.ringCount('100001001')).toBe(2)
    expect(ctx.readExcluding('100001001', -10, 0)).toEqual([])
    ctx.migrateChat('100001001', -20, -2000)
    expect(ctx.readExcluding('100001001', -2000, 0)).toHaveLength(1)
  })

  it('loads legacy v1 state files without sentAnswers and persists monotonic answer progress with TTL pruning', async () => {
    const filePath = makeStatePath()
    // Pre-step-5 v1 state file without sentAnswers field.
    writeFileSync(
      filePath,
      JSON.stringify({
        version: 1,
        bots: {
          '100001001': {
            updateOffset: 88,
            threads: {},
            seenPeople: {},
            seenMessages: { 'u:1': 1_700_000_000_000 },
            knownGroupChatIds: [-1001]
          }
        }
      }),
      'utf8'
    )
    const store = new TelegramStateStore(filePath)
    await store.load()
    expect(store.getOffset('100001001')).toBe(88)
    expect(store.getAnswerProgress('100001001', 'dm\0ans-1')).toBeUndefined()

    const t0 = 1_700_000_000_000
    await store.saveAnswerProgress('100001001', 'dm\0ans-1', { chunksSent: 2, posted: false }, t0)
    await store.saveAnswerProgress(
      '100001001',
      'dm\0ans-1',
      { chunksSent: 1, posted: true },
      t0 + 1
    )
    await store.flush()

    const reloaded = new TelegramStateStore(filePath)
    await reloaded.load()
    expect(reloaded.getAnswerProgress('100001001', 'dm\0ans-1')).toEqual({
      chunksSent: 2,
      posted: true,
      updatedAt: t0 + 1
    })

    // Expired answer progress is pruned after TTL.
    await reloaded.saveAnswerProgress(
      '100001001',
      'dm\0ans-2',
      { chunksSent: 1, posted: true },
      t0 + TELEGRAM_SEEN_MESSAGE_TTL_MS + 10
    )
    expect(reloaded.getAnswerProgress('100001001', 'dm\0ans-1')).toBeUndefined()
    expect(reloaded.getAnswerProgress('100001001', 'dm\0ans-2')?.posted).toBe(true)
  })

  it('persists pendingStatusMessages with v1 upgrade and downgrade compatibility', async () => {
    const filePath = makeStatePath()
    // Upgrade: current-release v1 state file without pendingStatusMessages loads cleanly.
    writeFileSync(
      filePath,
      JSON.stringify({
        version: 1,
        bots: {
          '100001001': {
            updateOffset: 55,
            threads: {},
            seenPeople: {},
            seenMessages: { 'm:10:1': 1_700_000_000_000 },
            knownGroupChatIds: [-1001],
            sentAnswers: {}
          }
        }
      }),
      'utf8'
    )
    const store = new TelegramStateStore(filePath)
    await store.load()
    expect(store.listPendingStatusMessages('100001001')).toEqual([])

    const t0 = 1_700_000_000_000
    await store.savePendingStatusMessage('100001001', {
      externalId: 'telegram:100001001:-1001:chain:10',
      chatId: -1001,
      messageId: 700,
      deliveryIds: ['tg:100001001:-1001:10'],
      createdAt: t0
    })
    await store.flush()

    // Downgrade: written JSON stays version 1 with all legacy fields intact; an older v1 reader
    // ignoring unknown bot keys recovers offset, seenMessages, knownGroupChatIds, and sentAnswers.
    const rawOnDisk: unknown = JSON.parse(readFileSync(filePath, 'utf8'))
    expect(rawOnDisk).toMatchObject({
      version: 1,
      bots: {
        '100001001': {
          updateOffset: 55,
          threads: {},
          seenPeople: {},
          seenMessages: { 'm:10:1': 1_700_000_000_000 },
          knownGroupChatIds: [-1001],
          sentAnswers: {},
          pendingStatusMessages: [
            {
              externalId: 'telegram:100001001:-1001:chain:10',
              chatId: -1001,
              messageId: 700,
              deliveryIds: ['tg:100001001:-1001:10'],
              createdAt: t0
            }
          ]
        }
      }
    })

    // Reloading reads the saved status ref, and removing it empties the list cleanly.
    const reloaded = new TelegramStateStore(filePath)
    await reloaded.load()
    expect(reloaded.listPendingStatusMessages('100001001')).toEqual([
      {
        externalId: 'telegram:100001001:-1001:chain:10',
        chatId: -1001,
        messageId: 700,
        deliveryIds: ['tg:100001001:-1001:10'],
        createdAt: t0
      }
    ])
    // Two chats with the same messageId stay distinct on upsert and removal.
    await reloaded.savePendingStatusMessage('100001001', {
      externalId: 'telegram:100001001:-2002:chain:10',
      chatId: -2002,
      messageId: 700,
      deliveryIds: ['tg:100001001:-2002:10'],
      createdAt: t0 + 1
    })
    expect(reloaded.listPendingStatusMessages('100001001')).toHaveLength(2)
    await reloaded.removePendingStatusMessage('100001001', -1001, 700)
    expect(reloaded.listPendingStatusMessages('100001001').map((e) => e.chatId)).toEqual([-2002])
    await reloaded.removePendingStatusMessage('100001001', -2002, 700)
    await reloaded.flush()
    const afterRemove = new TelegramStateStore(filePath)
    await afterRemove.load()
    expect(afterRemove.listPendingStatusMessages('100001001')).toEqual([])
  })
})
