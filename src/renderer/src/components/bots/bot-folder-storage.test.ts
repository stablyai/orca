// @vitest-environment happy-dom
import { expect, it } from 'vitest'
import { normalizeBotFolderMirror } from '../../../../shared/bots/bot-folder-mirror'
import { BOT_FOLDER_KEY } from './bot-folder-preference'
import { saveFolders } from './bot-folder-storage'
import { listBotFolders, readFolderLayout } from './bot-sidebar-folders'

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
