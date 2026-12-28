// @vitest-environment happy-dom
import { setImmediate } from 'node:timers/promises'
import { afterEach, expect, it, vi } from 'vitest'
import { applyOwnershipSnapshot } from '@/app-shell/window-ownership/arriving-folds'
import { setWindowOwnershipSnapshot } from '@/lib/workspace/ownership/window-ownership-client'
import { useAppStore } from '@/store'
import { botFolderFoldKey } from '#shared/bots/folders/bot-folder-mirror'
import { workspaceIdentityOf } from '#shared/window-ownership/window-claims'
import { BOT_FOLDER_KEY } from './bot-folder-preference'
import { moveToFolder, type FolderLayout } from './bot-sidebar-folders'
import { readBotFolderEntryFolded, readBotFolders, unfoldBotFolder } from './bot-folder-storage'

afterEach(() => {
  vi.unstubAllGlobals()
  localStorage.clear()
  setWindowOwnershipSnapshot({ claims: [], ownerByWorkspace: {} }, { hydrated: false })
  useAppStore.setState({ collapsedGroups: new Set(), botChatFolds: {} })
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
  { alreadyHere: false, folded: false },
  { alreadyHere: true, folded: true }
])(
  'carries an avatar reveal before the native mirror catches up (already here: $alreadyHere)',
  ({ alreadyHere, folded }) => {
    vi.stubGlobal('navigator', {
      locks: { request: async (_: string, run: () => boolean) => run() }
    })
    localStorage.setItem(BOT_FOLDER_KEY, JSON.stringify(foldedFolders))
    expect(unfoldBotFolder(botKey, () => true, { id: 'source', onFailure: vi.fn() })).toBe(true)
    expect(readBotFolderEntryFolded(botKey, 'source')).toBe(false)

    const windowKey = 'target'
    const claims = (['runtime:primary', 'runtime:other'] as const).map((hostId) => ({
      kind: 'bot' as const,
      hostId,
      botId: 'reviewer',
      homeWorkspaceKey: 'folder:home'
    }))
    const owners = claims.map(({ hostId, homeWorkspaceKey }) => [
      workspaceIdentityOf(hostId, homeWorkspaceKey),
      windowKey
    ])
    vi.stubGlobal('api', {
      ownership: { windowKey, windowKind: 'bot' },
      ui: { set: async () => {} }
    })
    useAppStore.setState({ collapsedGroups: new Set(foldedGroups) })
    setWindowOwnershipSnapshot(
      {
        claims: alreadyHere ? [{ windowKey, claims: claims.slice(1) }] : [],
        ownerByWorkspace: alreadyHere ? Object.fromEntries(owners.slice(1)) : {}
      },
      { hydrated: true }
    )
    applyOwnershipSnapshot({
      claims: [{ windowKey, claims }],
      ownerByWorkspace: Object.fromEntries(owners),
      foldsByWindow: { main: { collapsedGroups: foldedGroups, botChatFolds: {} } }
    })
    expect(readBotFolderEntryFolded(botKey, 'source')).toBe(folded)
    expect(useAppStore.getState().collapsedGroups.has('bot-folder:destination')).toBe(true)
  }
)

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
  ['another window moves the bot', moved, true],
  ['another window deletes the source', missingSource, true],
  ['the request expires', foldedFolders, false]
] as const)('preserves saved folds if %s before commit', async (_name, next, stillCurrent) => {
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
  let current = true
  expect(unfoldBotFolder(botKey, () => current, { id: 'source', onFailure })).toBe(true)
  const commit = await waiting.promise
  current = stillCurrent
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
