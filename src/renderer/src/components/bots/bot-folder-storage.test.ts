// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from 'vitest'
import type { BotFolderMirror } from '../../../../shared/bots/bot-folder-mirror'
import { normalizeBotFolderMirror } from '../../../../shared/bots/bot-folder-mirror'
import { BOT_FOLDER_KEY } from './bot-folder-preference'
import { readBotFolders, saveFolders, toggleBotFolder } from './bot-folder-storage'
import { listBotFolders, readFolderLayout, serializeFolderLayout } from './bot-sidebar-folders'

afterEach(() => {
  vi.unstubAllGlobals()
  localStorage.removeItem(BOT_FOLDER_KEY)
})

it('keeps the tree, manual slots and direct members after an older client saves a fold', async () => {
  const originalLocks = Object.getOwnPropertyDescriptor(navigator, 'locks')
  Object.defineProperty(navigator, 'locks', {
    configurable: true,
    value: { request: (_name: string, save: () => boolean) => Promise.resolve(save()) }
  })
  try {
    const layout = readFolderLayout(
      JSON.stringify({
        folders: [
          {
            id: 'team',
            name: 'Engineering',
            keys: ['local/first', 'folder:backend', 'local/last']
          },
          { id: 'other', name: 'Operations', keys: ['local/ops'] },
          { id: 'backend', name: 'Backend', keys: ['folder:api', 'local/backend'] },
          { id: 'api', name: 'API', keys: ['local/api'] }
        ],
        loose: ['local/loose', 'folder:other']
      })
    )
    expect(await saveFolders(() => layout)).toBe(true)

    const legacyEdit: unknown = JSON.parse(
      localStorage.getItem(BOT_FOLDER_KEY) ?? '',
      (key, value: unknown) => {
        if (key === 'keys' && Array.isArray(value)) {
          return value.filter(
            (member: unknown) => typeof member === 'string' && !member.startsWith('folder:')
          )
        }
        return value && typeof value === 'object' && 'id' in value && value.id === 'team'
          ? { ...value, folded: true }
          : value
      }
    )
    localStorage.setItem(BOT_FOLDER_KEY, JSON.stringify(legacyEdit))

    const restored = readFolderLayout(localStorage.getItem(BOT_FOLDER_KEY))
    expect(
      listBotFolders(restored).map(({ folder, depth }) => [
        folder.id,
        depth,
        folder.folded,
        folder.keys
      ])
    ).toEqual([
      ['team', 0, true, ['local/first', 'folder:backend', 'local/last']],
      ['backend', 1, false, ['folder:api', 'local/backend']],
      ['api', 2, false, ['local/api']],
      ['other', 0, false, ['local/ops']]
    ])
    expect(restored.loose).toEqual(['local/loose', 'folder:other'])
    expect(normalizeBotFolderMirror(legacyEdit).folders.map(({ id, keys }) => [id, keys])).toEqual([
      ['team', ['local/first', 'local/last']],
      ['backend', ['local/backend']],
      ['api', ['local/api']],
      ['other', ['local/ops']]
    ])
  } finally {
    localStorage.removeItem(BOT_FOLDER_KEY)
    if (originalLocks) {
      Object.defineProperty(navigator, 'locks', originalLocks)
    } else {
      Reflect.deleteProperty(navigator, 'locks')
    }
  }
})

it('tells main the saved fold again when a new one could not be saved', async () => {
  const folds: unknown[] = []
  vi.stubGlobal('api', {
    ui: {
      set: async ({ botSidebarFolders }: { botSidebarFolders: BotFolderMirror }) =>
        void folds.push(botSidebarFolders.folders.map(({ folded }) => folded))
    }
  })
  vi.stubGlobal('navigator', { locks: { request: async (_: string, run: () => boolean) => run() } })
  await saveFolders((layout) => ({
    ...layout,
    folders: [
      { id: 'f', name: 'Release', icon: { type: 'emoji', emoji: '🚀' }, keys: ['a'], folded: false }
    ]
  }))
  vi.stubGlobal('navigator', { locks: { request: () => Promise.reject(new Error('full')) } })
  toggleBotFolder(readBotFolders()[0]!)
  await vi.waitFor(() => expect(folds).toEqual([[true], [false]]))
})

it('preserves child slots while keeping direct order and membership from a flat writer', () => {
  const layout = readFolderLayout(
    JSON.stringify({
      folders: [
        {
          id: 'engineering',
          name: 'Engineering',
          keys: ['folder:backend', 'local/notes', 'folder:frontend', 'local/review']
        },
        { id: 'backend', name: 'Backend', keys: ['local/backend'] },
        { id: 'frontend', name: 'Frontend', keys: ['local/frontend'] }
      ]
    })
  )
  const stored = serializeFolderLayout(layout)
  const legacyWrite: unknown = JSON.parse(stored, (field, value: unknown) => {
    if (field !== 'keys' || !Array.isArray(value) || !value.includes('local/notes')) {
      return value
    }
    const opaque = value.filter(
      (key: unknown) => typeof key === 'string' && key.startsWith('\u0000')
    )
    return ['local/review', 'remote:test/new', ...opaque]
  })
  const restored = readFolderLayout(JSON.stringify(legacyWrite))
  expect(restored.folders[0]?.keys).toEqual([
    'folder:backend',
    'local/review',
    'folder:frontend',
    'remote:test/new'
  ])
  expect(readFolderLayout(serializeFolderLayout(restored))).toEqual(restored)
})
