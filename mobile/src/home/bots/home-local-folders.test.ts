import { afterEach, describe, expect, it, vi } from 'vitest'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../src/shared/execution-host/execution-host'
import { hostBotsKey } from '../../bots/core/host-bots-read'
import type { HomeBotFolderSource } from './home-bot-folders'
import type { HomeBotRow } from './home-bot-row-views'
import {
  EMPTY_LOCAL_FOLDERS_CONFIG,
  HOME_LOCAL_FOLDERS_KEY,
  MAX_LOCAL_FOLDER_KEYS_TOTAL,
  MAX_LOCAL_FOLDERS,
  buildLocalHomeBotFolders,
  countFolderMatches,
  decodeHomeLocalFolders,
  extractMemberId,
  findFolderOwningMember,
  resolveEffectiveBotFolders,
  type HomeLocalFoldersConfig
} from './home-local-folders'
import {
  createLocalFolder,
  deleteLocalFolder,
  exportLocalFoldersJson,
  moveLocalFolder,
  parseBotFoldersJson,
  updateLocalFolder
} from './home-local-folders-ops'

function makeBotRow(id: string, hostId = 'host-1', title = `Bot ${id}`): HomeBotRow {
  const keyPrefix = hostBotsKey(hostId)
  return {
    kind: 'bot',
    key: `${keyPrefix}\nbot:${id}`,
    placeKey: keyPrefix,
    computerKey: keyPrefix,
    pairedHostId: hostId,
    executionHost: LOCAL_EXECUTION_HOST_ID,
    hostLabel: 'Primary host',
    title,
    preview: '',
    age: '1m',
    unread: false,
    needsYou: 0,
    activityAt: 1000,
    bot: { id, name: title, paused: false } as Extract<HomeBotRow, { kind: 'bot' }>['bot'],
    dot: 'active',
    line: null,
    asking: false
  } as HomeBotRow
}

function makeGroupRow(id: string, hostId = 'host-1', title = `Group ${id}`): HomeBotRow {
  const keyPrefix = hostBotsKey(hostId)
  return {
    kind: 'group',
    key: `${keyPrefix}\ngroup:${id}`,
    placeKey: keyPrefix,
    computerKey: keyPrefix,
    pairedHostId: hostId,
    executionHost: LOCAL_EXECUTION_HOST_ID,
    hostLabel: 'Primary host',
    title,
    preview: '',
    age: '2m',
    unread: false,
    needsYou: 0,
    activityAt: 900,
    group: { id, name: title } as Extract<HomeBotRow, { kind: 'group' }>['group'],
    faces: [],
    dot: null
  } as HomeBotRow
}

describe('home-local-folders', () => {
  it('extracts trailing member id from all supported key shapes', () => {
    expect(extractMemberId('runtime:env-desktop-123/bot-alpha')).toBe('bot-alpha')
    expect(extractMemberId('host-abc\nbot:bot-beta')).toBe('bot-beta')
    expect(extractMemberId('host-abc\ngroup:grp-1')).toBe('grp-1')
    expect(extractMemberId('host-abc\nbot-gamma')).toBe('bot-gamma')
    expect(extractMemberId('local/bot-delta')).toBe('bot-delta')
    expect(extractMemberId('bot-pure')).toBe('bot-pure')
    expect(extractMemberId('   ')).toBeNull()
  })

  it('supports local folder CRUD with exclusive cross-folder membership transfer', () => {
    let config = EMPTY_LOCAL_FOLDERS_CONFIG
    const r1 = createLocalFolder(config, {
      name: 'Growth',
      icon: 'Rocket',
      color: '#8b5cf6',
      keys: ['runtime:desktop/bot-1', 'bot-2']
    })
    expect(r1.ok).toBe(true)
    config = r1.config
    const r2 = createLocalFolder(config, {
      name: 'Trading',
      icon: 'TrendingUp',
      color: '#22c55e',
      keys: ['bot-3']
    })
    expect(r2.ok).toBe(true)
    config = r2.config
    expect(config.folders).toHaveLength(2)
    const [f1, f2] = config.folders

    // Move bot-2 (stored as plain id) into f2 by updating f2 with a runtime-prefixed key for bot-2.
    const r3 = updateLocalFolder(config, f2.id, {
      name: 'Equities',
      keys: ['bot-3', 'runtime:other-host/bot-2']
    })
    expect(r3.ok).toBe(true)
    config = r3.config
    expect(config.folders[0].keys).toEqual(['runtime:desktop/bot-1'])
    expect(config.folders[1].name).toBe('Equities')
    expect(config.folders[1].keys).toEqual(['bot-3', 'runtime:other-host/bot-2'])

    expect(findFolderOwningMember(config, 'bot-2', f1.id)?.id).toBe(f2.id)
    expect(findFolderOwningMember(config, 'bot-2', f2.id)).toBeNull()

    config = deleteLocalFolder(config, f1.id)
    expect(config.folders).toHaveLength(1)
    expect(config.folders[0].id).toBe(f2.id)
  })

  it('reorders local folders up and down with boundary safety', () => {
    let config = EMPTY_LOCAL_FOLDERS_CONFIG
    config = createLocalFolder(config, { name: 'A' }).config
    config = createLocalFolder(config, { name: 'B' }).config
    config = createLocalFolder(config, { name: 'C' }).config
    const [a, b, c] = config.folders

    // Boundary no-ops
    expect(moveLocalFolder(config, a.id, 'up').folders.map((f) => f.name)).toEqual(['A', 'B', 'C'])
    expect(moveLocalFolder(config, c.id, 'down').folders.map((f) => f.name)).toEqual([
      'A',
      'B',
      'C'
    ])

    config = moveLocalFolder(config, c.id, 'up')
    expect(config.folders.map((f) => f.name)).toEqual(['A', 'C', 'B'])

    config = moveLocalFolder(config, b.id, 'up')
    expect(config.folders.map((f) => f.name)).toEqual(['A', 'B', 'C'])
    expect(b.id).toBeTruthy()
  })

  it('matches desktop runtime:<envId>/<botId> keys against connected host bots and groups in order', () => {
    const bot1 = makeBotRow('b1', 'host-1', 'Traffic Bot')
    const bot2 = makeBotRow('b2', 'host-1', 'Video Bot')
    const grp1 = makeGroupRow('g1', 'host-1', 'War Room')
    const rows = [bot2, grp1, bot1]

    const json = JSON.stringify({
      folders: [
        {
          id: 'folder-traffic',
          name: 'Growth',
          icon: 'Rocket',
          color: '#8b5cf6',
          folded: false,
          keys: [
            'runtime:desktop-env-99/b1',
            'runtime:desktop-env-99/g1',
            'runtime:desktop-env-99/missing-bot'
          ]
        },
        {
          id: 'folder-empty',
          name: 'Empty',
          icon: 'Star',
          color: '#ef4444',
          folded: false,
          keys: ['runtime:desktop-env-99/non-existent']
        },
        {
          id: 'folder-video',
          name: 'Content',
          icon: { type: 'lucide', name: 'Flame' },
          color: '#f97',
          folded: true,
          keys: ['runtime:desktop-env-99/b2']
        }
      ]
    })

    const parsed = parseBotFoldersJson(json, rows)
    expect(parsed.ok).toBe(true)
    if (!parsed.ok) {
      return
    }
    expect(parsed.stats.totalFolders).toBe(3)
    expect(parsed.stats.matchedFolders).toBe(2)
    expect(parsed.stats.totalKeys).toBe(5)
    expect(parsed.stats.matchedCount).toBe(3)
    expect(parsed.stats.unmatchedKeys).toEqual([
      'runtime:desktop-env-99/missing-bot',
      'runtime:desktop-env-99/non-existent'
    ])

    // Short hex expanded to 6-digit hex for folder row alpha tinting.
    expect(parsed.config.folders[2].color).toBe('#ff9977')
    expect(parsed.config.folders[2].icon).toBe('Flame')

    const built = buildLocalHomeBotFolders(parsed.config, rows)
    expect(built).toHaveLength(2)
    expect(built[0].name).toBe('Growth')
    // Member order follows JSON keys, NOT rows array order.
    expect(built[0].keys).toEqual([bot1.key, grp1.key])
    expect(built[0].pinKey).toBe('local\nfolder:folder-traffic')
    expect(built[1].name).toBe('Content')
    expect(built[1].keys).toEqual([bot2.key])
    expect(countFolderMatches(parsed.config.folders[0], rows)).toEqual({ matched: 2, total: 3 })

    // Round-trip export + decode
    const exported = exportLocalFoldersJson(parsed.config)
    const decoded = decodeHomeLocalFolders(exported)
    expect(decoded.folders.map((f) => f.id)).toEqual([
      'folder-traffic',
      'folder-empty',
      'folder-video'
    ])
  })

  it('supports double-encoded JSON strings from DevTools localStorage.getItem and rejects invalid input', () => {
    const inner = JSON.stringify({
      folders: [
        { id: 'f1', name: 'Double', icon: 'Layers', folded: false, keys: ['runtime:e1/b1'] }
      ]
    })
    const doubleEncoded = JSON.stringify(inner)
    const result = parseBotFoldersJson(doubleEncoded, [makeBotRow('b1')])
    expect(result.ok).toBe(true)
    if (result.ok) {
      expect(result.config.folders[0].name).toBe('Double')
      expect(result.stats.matchedCount).toBe(1)
    }

    expect(parseBotFoldersJson('', []).ok).toBe(false)
    expect(parseBotFoldersJson('not-json', []).ok).toBe(false)
    expect(parseBotFoldersJson('{"foo":1}', []).ok).toBe(false)
    expect(parseBotFoldersJson('{"folders":[]}', []).ok).toBe(false)
  })

  it('resolves duplicate and colliding folder ids without looping', () => {
    const twoFolderCollision = JSON.stringify({
      folders: [
        { id: 'local-2', name: 'A', keys: [] },
        { name: 'B', keys: [] }
      ]
    })
    const res1 = parseBotFoldersJson(twoFolderCollision, [])
    expect(res1.ok).toBe(true)
    if (res1.ok) {
      const ids = res1.config.folders.map((f) => f.id)
      expect(new Set(ids).size).toBe(2)
    }

    const threeFolderCollision = JSON.stringify({
      folders: [
        { id: 'a', name: '1', keys: [] },
        { id: 'a-3', name: '2', keys: [] },
        { id: 'a', name: '3', keys: [] }
      ]
    })
    const res2 = parseBotFoldersJson(threeFolderCollision, [])
    expect(res2.ok).toBe(true)
    if (res2.ok) {
      const ids = res2.config.folders.map((f) => f.id)
      expect(new Set(ids).size).toBe(3)
    }
  })

  it('prioritizes local folders over server folders and falls back when local is empty', () => {
    const bot1 = makeBotRow('b1', 'host-1', 'Alpha')
    const bot2 = makeBotRow('b2', 'host-1', 'Beta')
    const routeKey = hostBotsKey('host-1')
    const folderSource: HomeBotFolderSource = {
      routes: [
        {
          key: routeKey,
          pairedHostId: 'host-1',
          executionHost: LOCAL_EXECUTION_HOST_ID,
          installationId: 'inst-1',
          answer: {
            kind: 'bots',
            bots: [
              (bot1 as Extract<HomeBotRow, { kind: 'bot' }>).bot,
              (bot2 as Extract<HomeBotRow, { kind: 'bot' }>).bot
            ],
            folders: {
              folders: [
                {
                  id: 'srv-1',
                  name: 'Server Folder',
                  folded: false,
                  keys: [`${LOCAL_EXECUTION_HOST_ID}/b2`]
                }
              ]
            }
          }
        } as unknown as HomeBotFolderSource['routes'][number]
      ],
      rows: [bot1, bot2],
      hostNames: new Map([['host-1', 'Primary host']])
    }

    // Empty local config falls back to server botSidebarFolders.
    const fallback = resolveEffectiveBotFolders({
      localConfig: EMPTY_LOCAL_FOLDERS_CONFIG,
      folderSource
    })
    expect(fallback.source).toBe('server')
    expect(fallback.folders).toHaveLength(1)
    expect(fallback.folders[0].name).toBe('Server Folder')

    // Non-empty local config overrides server folders completely.
    const localResult = createLocalFolder(EMPTY_LOCAL_FOLDERS_CONFIG, {
      name: 'Local Override',
      keys: ['runtime:desktop/b1']
    })
    expect(localResult.ok).toBe(true)
    const localConfig = localResult.config
    const overridden = resolveEffectiveBotFolders({ localConfig, folderSource })
    expect(overridden.source).toBe('local')
    expect(overridden.folders).toHaveLength(1)
    expect(overridden.folders[0].name).toBe('Local Override')
    expect(overridden.folders[0].keys).toEqual([bot1.key])
  })

  it('rejects createLocalFolder and updateLocalFolder when folder or member limits would be exceeded', () => {
    const fullFoldersConfig: HomeLocalFoldersConfig = {
      folders: Array.from({ length: MAX_LOCAL_FOLDERS }, (_, idx) => ({
        id: `f-${idx}`,
        name: `Folder ${idx}`,
        folded: false,
        keys: []
      }))
    }
    const overFolderLimit = createLocalFolder(fullFoldersConfig, { name: 'Overflow' })
    expect(overFolderLimit).toEqual({
      ok: false,
      errorCode: 'too_many_folders',
      config: fullFoldersConfig
    })

    const maxKeysConfig: HomeLocalFoldersConfig = {
      folders: [
        {
          id: 'f-1',
          name: 'Full',
          folded: false,
          keys: Array.from({ length: MAX_LOCAL_FOLDER_KEYS_TOTAL }, (_, idx) => `bot-${idx}`)
        },
        {
          id: 'f-2',
          name: 'Other',
          folded: false,
          keys: []
        }
      ]
    }
    const overKeysCreate = createLocalFolder(maxKeysConfig, {
      name: 'Extra',
      keys: ['bot-overflow']
    })
    expect(overKeysCreate).toEqual({
      ok: false,
      errorCode: 'too_many_keys',
      config: maxKeysConfig
    })

    const overKeysUpdate = updateLocalFolder(maxKeysConfig, 'f-2', {
      keys: ['bot-overflow']
    })
    expect(overKeysUpdate).toEqual({
      ok: false,
      errorCode: 'too_many_keys',
      config: maxKeysConfig
    })

    // Moving an already-tracked member across folders at the 2000-key ceiling stays within limit.
    const transferAtCeiling = updateLocalFolder(maxKeysConfig, 'f-2', {
      keys: ['bot-0']
    })
    expect(transferAtCeiling.ok).toBe(true)
    expect(transferAtCeiling.config.folders[0].keys).toHaveLength(MAX_LOCAL_FOLDER_KEYS_TOTAL - 1)
    expect(transferAtCeiling.config.folders[1].keys).toEqual(['bot-0'])
  })
})

describe('home-local-folders boot read failure recovery', () => {
  afterEach(() => {
    vi.doUnmock('@react-native-async-storage/async-storage')
    vi.resetModules()
  })

  it('retries storage read before editing after a failed boot read and preserves existing folders', async () => {
    const persisted = JSON.stringify({
      folders: [{ id: 'existing-1', name: 'Existing', folded: false, keys: ['bot-1'] }]
    })
    const getItem = vi.fn(async (_key: string) => persisted)
    const setItem = vi.fn(async (_key: string, _value: string) => undefined)
    const removeItem = vi.fn(async (_key: string) => undefined)
    vi.resetModules()
    vi.doMock('@react-native-async-storage/async-storage', () => ({
      default: { getItem, setItem, removeItem }
    }))

    const store = await import('./home-local-folders')
    const ops = await import('./home-local-folders-ops')

    // Boot multiGet failed -> undefined passed to seedHomeLocalFolders.
    store.seedHomeLocalFolders(Promise.resolve(undefined))
    await Promise.resolve()

    const ok = await store.editHomeLocalFolders((prev) => {
      const res = ops.createLocalFolder(prev, { name: 'Added', keys: ['bot-2'] })
      return res.ok ? res.config : null
    })

    expect(ok).toBe(true)
    expect(getItem).toHaveBeenCalledWith(HOME_LOCAL_FOLDERS_KEY)
    expect(setItem).toHaveBeenCalledTimes(1)
    const written = JSON.parse(String(setItem.mock.calls[0]?.[1])) as HomeLocalFoldersConfig
    expect(written.folders.map((folder) => folder.name)).toEqual(['Existing', 'Added'])
  })

  it('aborts save without overwriting storage when retry read also fails', async () => {
    const getItem = vi.fn(async () => {
      throw new Error('storage offline')
    })
    const setItem = vi.fn(async () => undefined)
    const removeItem = vi.fn(async () => undefined)
    vi.resetModules()
    vi.doMock('@react-native-async-storage/async-storage', () => ({
      default: { getItem, setItem, removeItem }
    }))

    const store = await import('./home-local-folders')
    store.seedHomeLocalFolders(Promise.resolve(undefined))
    await Promise.resolve()

    const onFailure = vi.fn()
    const ok = await store.saveHomeLocalFolders(
      { folders: [{ id: 'new-1', name: 'New', folded: false, keys: [] }] },
      onFailure
    )

    expect(ok).toBe(false)
    expect(onFailure).toHaveBeenCalledTimes(1)
    expect(setItem).not.toHaveBeenCalled()
    expect(removeItem).not.toHaveBeenCalled()
  })

  it('refuses a stale full-config save when retry read finds unhydrated folders on disk', async () => {
    const persisted = JSON.stringify({
      folders: [{ id: 'existing-1', name: 'Existing', folded: false, keys: ['bot-1'] }]
    })
    const getItem = vi.fn(async (_key: string) => persisted)
    const setItem = vi.fn(async (_key: string, _value: string) => undefined)
    const removeItem = vi.fn(async (_key: string) => undefined)
    vi.resetModules()
    vi.doMock('@react-native-async-storage/async-storage', () => ({
      default: { getItem, setItem, removeItem }
    }))

    const store = await import('./home-local-folders')
    store.seedHomeLocalFolders(Promise.resolve(undefined))
    await Promise.resolve()

    const onFailure = vi.fn()
    const ok = await store.saveHomeLocalFolders(
      { folders: [{ id: 'stale-1', name: 'Stale Replace', folded: false, keys: [] }] },
      onFailure
    )

    expect(ok).toBe(false)
    expect(onFailure).toHaveBeenCalledTimes(1)
    expect(setItem).not.toHaveBeenCalled()
    expect(removeItem).not.toHaveBeenCalled()
  })
})
