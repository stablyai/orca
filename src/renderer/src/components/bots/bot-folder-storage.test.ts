// @vitest-environment happy-dom
import { setImmediate } from 'node:timers/promises'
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
const missingSource: FolderLayout = {
  ...foldedFolders,
  folders: foldedFolders.folders.filter(({ id }) => id !== 'source')
}
const foldedGroups = [botFolderFoldKey('source'), botFolderFoldKey('destination')]

it.each([
  { windowKind: 'main', reason: 'a stale avatar', layout: moved, current: true },
  { windowKind: 'bot', reason: 'a stale avatar', layout: moved, current: true },
  { windowKind: 'main', reason: 'a missing folder', layout: missingSource, current: true },
  { windowKind: 'bot', reason: 'an expired request', layout: foldedFolders, current: false }
])(
  'rejects $reason without changing folds in a $windowKind window',
  ({ windowKind, layout, current }) => {
    const onFailure = vi.fn()
    vi.stubGlobal('api', { ownership: { windowKind }, ui: { set: async () => {} } })
    vi.stubGlobal('navigator', {
      locks: { request: async (_: string, run: () => boolean) => run() }
    })
    useAppStore.setState({ collapsedGroups: new Set(foldedGroups) })
    const before = JSON.stringify(layout)
    localStorage.setItem(BOT_FOLDER_KEY, before)

    expect(unfoldBotFolder(botKey, () => current, { id: 'source', onFailure })).toBe(false)
    expect(onFailure).toHaveBeenCalledOnce()
    expect(localStorage.getItem(BOT_FOLDER_KEY)).toBe(before)
    expect([...useAppStore.getState().collapsedGroups]).toEqual(foldedGroups)
  }
)

it.each([
  ['moves the bot', moved],
  ['deletes the source', missingSource]
] as const)('preserves saved folds if another window %s before commit', async (_name, next) => {
  const onFailure = vi.fn()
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
  expect(unfoldBotFolder(botKey, () => true, { id: 'source', onFailure })).toBe(true)
  const commit = await waiting.promise
  const before = JSON.stringify(next)
  localStorage.setItem(BOT_FOLDER_KEY, before)

  finished.resolve(commit())
  expect(onFailure).toHaveBeenCalledOnce()
  await setImmediate()
  expect(localStorage.getItem(BOT_FOLDER_KEY)).toBe(before)
  expect([...useAppStore.getState().collapsedGroups]).toEqual([])
  expect(onFailure).toHaveBeenCalledOnce()
})

it('reports a failed save without changing the saved fold', async () => {
  const onFailure = vi.fn()
  vi.stubGlobal('navigator', { locks: { request: () => Promise.reject(new Error('unavailable')) } })
  const before = JSON.stringify(foldedFolders)
  localStorage.setItem(BOT_FOLDER_KEY, before)

  expect(unfoldBotFolder(botKey, () => true, { id: 'source', onFailure })).toBe(true)
  await setImmediate()
  expect(onFailure).toHaveBeenCalledOnce()
  expect(localStorage.getItem(BOT_FOLDER_KEY)).toBe(before)
})

it.each([
  { windowKind: 'main', savedFold: false, localFolds: foldedGroups },
  { windowKind: 'bot', savedFold: true, localFolds: [botFolderFoldKey('destination')] }
])(
  'opens the expected folder in a $windowKind window without cancelling the reveal',
  async ({ windowKind, savedFold, localFolds }) => {
    const onFailure = vi.fn()
    vi.stubGlobal('api', { ownership: { windowKind }, ui: { set: async () => {} } })
    vi.stubGlobal('navigator', {
      locks: { request: async (_: string, run: () => boolean) => run() }
    })
    useAppStore.setState({ collapsedGroups: new Set(foldedGroups) })
    localStorage.setItem(BOT_FOLDER_KEY, JSON.stringify(foldedFolders))

    expect(unfoldBotFolder(botKey, () => true, { id: 'source', onFailure })).toBe(true)
    await setImmediate()
    expect(onFailure).not.toHaveBeenCalled()
    expect(readBotFolders()).toMatchObject([
      { id: 'source', folded: savedFold, keys: [botKey, 'runtime:other/reviewer'] },
      { id: 'destination', folded: true, keys: [] }
    ])
    expect([...useAppStore.getState().collapsedGroups]).toEqual(localFolds)
  }
)
