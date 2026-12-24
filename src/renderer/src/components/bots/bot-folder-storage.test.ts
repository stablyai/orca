// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store'
import { botFolderFoldKey, type BotFolderMirror } from '../../../../shared/bots/bot-folder-mirror'
import { BOT_FOLDER_KEY } from './bot-folder-preference'
import { moveToFolder, type FolderLayout } from './bot-sidebar-folders'
import { readBotFolders, saveFolders, toggleBotFolder, unfoldBotFolder } from './bot-folder-storage'

afterEach(() => {
  vi.unstubAllGlobals()
  localStorage.clear()
  useAppStore.setState({ collapsedGroups: new Set() })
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
  toggleBotFolder(readBotFolders()[0])
  await vi.waitFor(() => expect(folds).toEqual([[true], [false]]))
})

const botKey = 'runtime:primary/reviewer'
const foldedFolders: FolderLayout = {
  folders: [
    {
      id: 'source',
      name: 'Source',
      icon: 'Layers',
      keys: [botKey, 'runtime:other/reviewer'],
      folded: true
    },
    { id: 'destination', name: 'Destination', icon: 'Layers', keys: [], folded: true }
  ],
  loose: []
}
const moved = moveToFolder(foldedFolders, [botKey], { folder: 'destination' })
const expectedFolder = { id: 'source', onFailure: () => {} }

it.each(['main', 'bot'])('preserves folds in a %s window with a stale avatar', (windowKind) => {
  vi.stubGlobal('api', { ownership: { windowKind }, ui: { set: async () => {} } })
  vi.stubGlobal('navigator', { locks: { request: async (_: string, run: () => boolean) => run() } })
  useAppStore.setState({
    collapsedGroups: new Set([botFolderFoldKey('source'), botFolderFoldKey('destination')])
  })
  const before = JSON.stringify(moved)
  localStorage.setItem(BOT_FOLDER_KEY, before)

  expect(unfoldBotFolder(botKey, () => true, expectedFolder)).toBe(false)
  expect(localStorage.getItem(BOT_FOLDER_KEY)).toBe(before)
  expect([...useAppStore.getState().collapsedGroups]).toEqual([
    botFolderFoldKey('source'),
    botFolderFoldKey('destination')
  ])
})

it.each([
  ['moves the bot', moved],
  [
    'deletes the source',
    { ...foldedFolders, folders: foldedFolders.folders.filter(({ id }) => id !== 'source') }
  ]
] as const)('preserves saved folds if another window %s before commit', async (_name, next) => {
  const waiting = Promise.withResolvers<() => boolean>()
  const finished = Promise.withResolvers<boolean>()
  vi.stubGlobal('navigator', {
    locks: {
      request: (_: string, run: () => boolean) => {
        waiting.resolve(run)
        return finished.promise
      }
    }
  })
  localStorage.setItem(BOT_FOLDER_KEY, JSON.stringify(foldedFolders))
  expect(unfoldBotFolder(botKey, () => true, expectedFolder)).toBe(true)
  const commit = await waiting.promise
  const before = JSON.stringify(next)
  localStorage.setItem(BOT_FOLDER_KEY, before)

  finished.resolve(commit())
  await finished.promise
  expect(localStorage.getItem(BOT_FOLDER_KEY)).toBe(before)
})
