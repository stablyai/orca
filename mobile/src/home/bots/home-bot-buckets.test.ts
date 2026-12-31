import { describe, expect, it } from 'vitest'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../src/shared/execution-host/execution-host'
import { hostBotsKey } from '../../bots/core/host-bots-read'
import type { HomeBotFolder, HomeBotFolderSource } from './home-bot-folders'
import type { HomeBotPlaces } from './home-bot-pins'
import type { HomeBotRow } from './home-bot-row-views'
import {
  arrangeBotsInFolderOrder,
  classifyBotRowTier,
  orderedHomeBotFolders,
  DEFAULT_DORMANT_WINDOW_MS,
  selectPinnedBotStripRows,
  selectUpdatesBucket
} from './home-bot-buckets'

function makeBotRow(overrides: Partial<HomeBotRow> & { id: string }): HomeBotRow {
  const { id, ...rest } = overrides
  return {
    kind: 'bot',
    key: `${hostBotsKey('host1')}\nbot:${id}`,
    placeKey: hostBotsKey('host1'),
    computerKey: hostBotsKey('host1'),
    pairedHostId: 'host1',
    executionHost: LOCAL_EXECUTION_HOST_ID,
    hostLabel: 'Primary host',
    title: `Bot ${id}`,
    preview: `Preview ${id}`,
    age: '1m',
    unread: false,
    needsYou: 0,
    activityAt: 1000,
    bot: {
      id,
      name: `Bot ${id}`,
      folderWorkspaceId: `home-${id}`,
      paused: false,
      chatSessionId: `chat-${id}`
    } as Extract<HomeBotRow, { kind: 'bot' }>['bot'],
    dot: 'active',
    line: null,
    asking: false,
    ...rest
  } as HomeBotRow
}

function makeGroupRow(id: string, overrides: Partial<HomeBotRow> = {}): HomeBotRow {
  return {
    kind: 'group',
    key: `${hostBotsKey('host1')}\ngroup:${id}`,
    placeKey: hostBotsKey('host1'),
    computerKey: hostBotsKey('host1'),
    pairedHostId: 'host1',
    executionHost: LOCAL_EXECUTION_HOST_ID,
    hostLabel: 'Primary host',
    title: `Group ${id}`,
    preview: 'latest post',
    age: '2m',
    unread: false,
    needsYou: 0,
    activityAt: 2000,
    group: { id, name: `Group ${id}` } as Extract<HomeBotRow, { kind: 'group' }>['group'],
    faces: [],
    dot: 'active',
    ...overrides
  } as HomeBotRow
}

describe('home-bot-buckets', () => {
  it('classifies attention tiers with working > unread matching MobileHomeBotFace', () => {
    const needYouAndUnread = makeBotRow({ id: 'a', needsYou: 2, unread: true, dot: 'working' })
    const askingById = makeBotRow({ id: 'b', needsYou: 0, unread: true, dot: 'active' })
    const workingAndUnread = makeBotRow({ id: 'c', needsYou: 0, unread: true, dot: 'working' })
    const workingOnly = makeBotRow({ id: 'd', needsYou: 0, unread: false, dot: 'working' })
    const unreadReport = makeBotRow({ id: 'u', needsYou: 0, unread: true, dot: 'active' })
    const paused = makeBotRow({
      id: 'e',
      dot: 'inactive',
      bot: { id: 'e', name: 'Bot e', paused: true } as Extract<HomeBotRow, { kind: 'bot' }>['bot']
    })
    const offline = makeBotRow({ id: 'off', dot: 'inactive', offline: true })
    const idle = makeBotRow({ id: 'f', dot: 'active' })

    const askingIds = new Set(['b'])
    expect(classifyBotRowTier(needYouAndUnread, askingIds)).toBe('need_you')
    expect(classifyBotRowTier(askingById, askingIds)).toBe('need_you')
    expect(classifyBotRowTier(workingAndUnread, askingIds)).toBe('working')
    expect(classifyBotRowTier(workingOnly, askingIds)).toBe('working')
    expect(classifyBotRowTier(unreadReport, askingIds)).toBe('unread')
    expect(classifyBotRowTier(paused, askingIds)).toBe('asleep')
    expect(classifyBotRowTier(offline, askingIds)).toBe('asleep')
    expect(classifyBotRowTier(idle, askingIds)).toBe('idle')
  })

  it('excludes need_you and working from unread, and keeps all non-need_you rows within 24h in recent24h', () => {
    const now = 100_000_000
    const dailyReport = makeBotRow({
      id: 'daily',
      unread: true,
      needsYou: 0,
      activityAt: now - 60_000
    })
    const workingUnread = makeBotRow({
      id: 'working-unread',
      unread: true,
      needsYou: 0,
      dot: 'working',
      activityAt: now - 20_000
    })
    const needYouUnread = makeBotRow({
      id: 'ask-unread',
      unread: true,
      needsYou: 1,
      activityAt: now - 10_000
    })
    const askingIdOnly = makeBotRow({
      id: 'ask-by-id',
      unread: false,
      needsYou: 0,
      activityAt: now - 5_000
    })
    const permOnly = makeBotRow({
      id: 'perm',
      unread: true,
      needsYou: 0,
      dot: 'permission',
      activityAt: now - 2_000
    })
    const groupUnread = makeGroupRow('ops', { unread: true, activityAt: now - 30_000 })
    const readRecent = makeBotRow({ id: 'recent', unread: false, activityAt: now - 3_600_000 })
    const readOld = makeBotRow({ id: 'old', unread: false, activityAt: now - 48 * 3_600_000 })
    const unreadOld = makeBotRow({
      id: 'unread-old',
      unread: true,
      activityAt: now - 30 * 3_600_000
    })

    const bucket = selectUpdatesBucket(
      [
        dailyReport,
        workingUnread,
        needYouUnread,
        askingIdOnly,
        permOnly,
        groupUnread,
        readRecent,
        readOld,
        unreadOld
      ],
      new Set(['ask-by-id']),
      now
    )
    // Working bots (even with unread: true) and need_you bots are excluded from unread.
    expect(bucket.unread.map((r) => r.key)).toEqual([
      groupUnread.key,
      dailyReport.key,
      unreadOld.key
    ])
    expect(bucket.unreadOnlyCount).toBe(3)
    expect(bucket.unreadOnlyCount).toBe(bucket.unread.length)
    // recent24h retains read, unread, and working rows within 24h in activityAt desc order, excluding need_you and >24h rows.
    expect(bucket.recent24h.map((r) => r.key)).toEqual([
      workingUnread.key,
      groupUnread.key,
      dailyReport.key,
      readRecent.key
    ])
  })

  it('filters Feed top strip strictly to pinned bots in pin order (returns [] when 0 pins)', () => {
    const b1 = makeBotRow({ id: 'b1' })
    const b2 = makeBotRow({ id: 'b2' })
    const b3 = makeBotRow({ id: 'b3' })
    const routes = [
      {
        key: hostBotsKey('host1'),
        pairedHostId: 'host1',
        executionHost: LOCAL_EXECUTION_HOST_ID,
        installationId: 'inst-A'
      }
    ] as unknown as HomeBotFolderSource['routes']

    expect(selectPinnedBotStripRows([b1, b2, b3], [], routes)).toEqual([])
    expect(selectPinnedBotStripRows([b1, b2, b3], ['host1:local\nfolder:f1'], routes)).toEqual([])

    const pinned = selectPinnedBotStripRows(
      [b1, b2, b3],
      ['install:inst-A\nbot:b3', `${hostBotsKey('host1')}\nbot:b1`, 'install:inst-A\nfolder:f1'],
      routes
    )
    expect(pinned.map((r) => r.key)).toEqual([b3.key, b1.key])
  })

  it('preserves exact PC folder order and member order regardless of activityAt', () => {
    const b1 = makeBotRow({ id: 'b1', activityAt: 100 })
    const b2 = makeBotRow({ id: 'b2', activityAt: 9000 })
    const b3 = makeBotRow({ id: 'b3', activityAt: 50 })
    const b4 = makeBotRow({ id: 'b4', activityAt: 99999 })
    const loose = makeBotRow({ id: 'loose', activityAt: 50000 })

    const source: HomeBotFolderSource = {
      hostNames: new Map([['host1', 'Primary host']]),
      rows: [b4, loose, b2, b1, b3],
      routes: [
        {
          key: hostBotsKey('host1'),
          pairedHostId: 'host1',
          executionHost: LOCAL_EXECUTION_HOST_ID,
          mode: 'live',
          readAt: 1,
          answer: {
            kind: 'bots',
            enabled: true,
            bots: [],
            waits: {},
            needsYou: {},
            folders: {
              folders: [
                {
                  id: 'f-first',
                  name: 'Core Work',
                  folded: false,
                  keys: [`${LOCAL_EXECUTION_HOST_ID}/b1`, `${LOCAL_EXECUTION_HOST_ID}/b2`]
                },
                {
                  id: 'f-second',
                  name: 'Personal',
                  folded: true,
                  keys: [`${LOCAL_EXECUTION_HOST_ID}/b3`, `${LOCAL_EXECUTION_HOST_ID}/b4`]
                }
              ]
            }
          }
        } as unknown as HomeBotFolderSource['routes'][number]
      ]
    }

    const folders = orderedHomeBotFolders(source)
    expect(folders.map((f) => f.name)).toEqual(['Core Work', 'Personal'])
    expect(folders[0]!.keys).toEqual([b1.key, b2.key])
    expect(folders[1]!.keys).toEqual([b3.key, b4.key])

    const places: HomeBotPlaces = new Map()
    const arranged = arrangeBotsInFolderOrder({
      listedRows: [b4, loose, b2, b1, b3],
      folders,
      places,
      titles: new Map([
        [b1.key, b1.title],
        [b2.key, b2.title],
        [b3.key, b3.title],
        [b4.key, b4.title],
        [loose.key, loose.title]
      ])
    })
    expect(arranged.folders.map((f) => f.folder.name)).toEqual(['Core Work', 'Personal'])
    expect(arranged.folders[0]!.folder.rows.map((r) => r.key)).toEqual([b1.key, b2.key])
    expect(arranged.folders[1]!.folder.rows.map((r) => r.key)).toEqual([b3.key, b4.key])
    expect(arranged.loose.map((r) => r.key)).toEqual([loose.key])
  })

  it('keeps asking bots inside their PC folder and places pinned bots/folders first in pin order', () => {
    const b1 = makeBotRow({ id: 'b1', needsYou: 1, dot: 'permission', activityAt: 100 })
    const b2 = makeBotRow({ id: 'b2', activityAt: 200 })
    const g1 = makeGroupRow('g1', { activityAt: 300 })

    const f1: HomeBotFolder = {
      id: 'host1/f1',
      name: 'Alpha',
      folded: false,
      keys: [b1.key, b2.key],
      hostLabel: 'Primary host',
      pinKey: 'host1:local\nfolder:f1'
    }
    const f2: HomeBotFolder = {
      id: 'host1/f2',
      name: 'Beta',
      folded: false,
      keys: [g1.key],
      hostLabel: 'Primary host',
      pinKey: 'host1:local\nfolder:f2'
    }

    const places: HomeBotPlaces = new Map([
      [f2.pinKey, { position: 1, count: 2 }],
      [b2.key, { position: 2, count: 2 }]
    ])

    const arranged = arrangeBotsInFolderOrder({
      listedRows: [b1, b2, g1],
      folders: [f1, f2],
      places,
      titles: new Map([
        [b1.key, b1.title],
        [b2.key, b2.title],
        [g1.key, g1.title]
      ])
    })

    expect(arranged.pinned.map((e) => (e.kind === 'folder' ? e.folder.name : e.row.key))).toEqual([
      'Beta',
      b2.key
    ])
    expect(arranged.folders.map((f) => f.folder.name)).toEqual(['Alpha'])
    expect(arranged.folders[0]!.folder.rows.map((r) => r.key)).toEqual([b1.key])
    expect(arranged.folders[0]!.folder.elsewhere).toEqual([b2.title])
  })

  it('collects dormant >7d bots oldest-first while excluding recent, 1d-7d, new <7d, active, unread, and offline rows', () => {
    const day = 24 * 60 * 60 * 1000
    const now = 30 * day

    const noHistoryNoCreated = makeBotRow({ id: 'zero', activityAt: 0 })
    const noHistoryNoCreatedB = makeBotRow({ id: 'zero-b', activityAt: 0 })
    const createdOldNoActivity = makeBotRow({
      id: 'created-old',
      activityAt: 0,
      bot: {
        id: 'created-old',
        name: 'Bot created-old',
        paused: false,
        createdAt: now - 14 * day
      } as Extract<HomeBotRow, { kind: 'bot' }>['bot']
    })
    const createdNewNoActivity = makeBotRow({
      id: 'created-new',
      activityAt: 0,
      bot: {
        id: 'created-new',
        name: 'Bot created-new',
        paused: false,
        createdAt: now - 2 * day
      } as Extract<HomeBotRow, { kind: 'bot' }>['bot']
    })
    const dormantPaused = makeBotRow({
      id: 'paused-old',
      activityAt: now - 20 * day,
      dot: 'inactive',
      bot: {
        id: 'paused-old',
        name: 'Bot paused-old',
        paused: true
      } as Extract<HomeBotRow, { kind: 'bot' }>['bot']
    })
    const dormantIdle = makeBotRow({ id: 'idle-old', activityAt: now - 10 * day })
    const dormantGroup = makeGroupRow('old-group', { activityAt: now - 8 * day })
    const midRange3d = makeBotRow({ id: 'mid-3d', activityAt: now - 3 * day })
    const exact7dBoundary = makeBotRow({
      id: 'exact-7d',
      activityAt: now - DEFAULT_DORMANT_WINDOW_MS
    })
    const recent = makeBotRow({ id: 'recent-1h', activityAt: now - 3_600_000 })

    // Strictly excluded even when older than 7d or activityAt === 0
    const excludedNeedYouCount = makeBotRow({
      id: 'need-you-old',
      needsYou: 1,
      activityAt: now - 30 * day
    })
    const excludedPermission = makeBotRow({
      id: 'perm-old',
      dot: 'permission',
      activityAt: 0
    })
    const excludedAskingById = makeBotRow({
      id: 'ask-id-old',
      activityAt: now - 15 * day
    })
    const excludedWorking = makeBotRow({
      id: 'working-old',
      dot: 'working',
      activityAt: now - 12 * day
    })
    const excludedUnread = makeBotRow({
      id: 'unread-old',
      unread: true,
      activityAt: now - 12 * day
    })
    const excludedOffline = makeBotRow({
      id: 'offline-old',
      offline: true,
      dot: 'inactive',
      activityAt: 0
    })

    const bucket = selectUpdatesBucket(
      [
        dormantGroup,
        dormantIdle,
        noHistoryNoCreatedB,
        dormantPaused,
        createdOldNoActivity,
        createdNewNoActivity,
        noHistoryNoCreated,
        midRange3d,
        exact7dBoundary,
        recent,
        excludedNeedYouCount,
        excludedPermission,
        excludedAskingById,
        excludedWorking,
        excludedUnread,
        excludedOffline
      ],
      new Set(['ask-id-old']),
      now
    )

    expect(bucket.recent24h.map((r) => r.key)).toEqual([recent.key])
    expect(bucket.dormant7d.map((r) => r.key)).toEqual([
      noHistoryNoCreated.key,
      noHistoryNoCreatedB.key,
      dormantPaused.key,
      createdOldNoActivity.key,
      dormantIdle.key,
      dormantGroup.key
    ])

    // Custom dormantWindowMs override: 2 days includes midRange3d (3d) and exact7dBoundary (7d)
    const customBucket = selectUpdatesBucket(
      [midRange3d, exact7dBoundary, createdNewNoActivity, recent],
      undefined,
      now,
      24 * 60 * 60 * 1000,
      2 * day
    )
    expect(customBucket.dormant7d.map((r) => r.key)).toEqual([exact7dBoundary.key, midRange3d.key])
  })
})
