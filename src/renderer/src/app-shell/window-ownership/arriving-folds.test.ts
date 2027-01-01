// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { BOT_FOLDER_KEY } from '@/components/bots/folders/bot-folder-preference'
import { applyBotFolderAction } from '@/components/bots/folders/bot-folder-action'
import {
  readBotFolderHandoff,
  receivingBotFolderOrigins,
  shareBotFolderFolds,
  snapshotBotFolderHandoff,
  stopReceivingBotFolds
} from '@/components/bots/folders/bot-folder-handoff'
import {
  hasPendingBotFolderToggle,
  readBotFolders,
  saveFolders,
  startBotFolderReveal,
  toggleBotFolder
} from '@/components/bots/folders/bot-folder-storage'
import { moveToFolder } from '@/components/bots/folders/bot-sidebar-folders'
import { publishBots } from '@/lib/bot-catalog-snapshot'
import { setWindowOwnershipSnapshot } from '@/lib/workspace/ownership/window-ownership-client'
import { useAppStore } from '@/store'
import { botChatFoldKey } from '#shared/bots/chat-tree/bot-chat-tree'
import type { Bot } from '#shared/bot-types'
import type { FolderWorkspace } from '#shared/folder-workspaces/folder-workspace-types'
import type { ProjectGroup } from '#shared/project/groups/project-group-types'
import type { Repo } from '#shared/repository/repo-types'
import type {
  WindowClaim,
  WindowFolds,
  WindowOwnershipSnapshot
} from '#shared/window-ownership/window-claims'
import type { Worktree } from '#shared/worktree/types'
import { observeFolderMirror, queueFolderWrites } from './arriving-folds-test-support'
import { applyOwnershipSnapshot } from './arriving-folds'
import { restoreBotFolderOrigins } from './bot-folder-arrivals'
import { takeDeferredCloses } from './deferred-bot-closes'

const initial = useAppStore.getState()

// oxlint-disable typescript/consistent-type-assertions -- SAFETY: the sidebar list reads only these fields.
const group = (id: string, parentGroupId: string | null) =>
  ({ id, name: id, parentGroupId, tabOrder: 0, executionHostId: 'local' }) as ProjectGroup
const repo = (id: string, projectGroupId: string) =>
  ({ id, path: `/${id}`, displayName: id, projectGroupId }) as Repo
const worktree = (id: string) =>
  ({ id, repoId: id.split('::')[0], hostId: 'local', displayName: id, path: id }) as Worktree
const bot = (id: string) => ({ id, hostId: 'local', folderWorkspaceId: `${id}-home` }) as Bot
const home = (id: string) => ({ id: `${id}-home`, name: id }) as FolderWorkspace
// oxlint-enable typescript/consistent-type-assertions

const WS = { outer: 'local|app::/a', inner: 'local|api::/b', inner2: 'local|api::/c' }
const HOME = 'local|folder:crew-home'
const ALL_FOLDED = ['project-group:outer', 'project-group:inner', 'project:repo:api']

const claimOf = (identity: string): WindowClaim => ({
  kind: 'workspace',
  hostId: 'local',
  workspaceKey: identity.slice('local|'.length)
})
const owned = (workspaces: readonly string[], claims = workspaces.map(claimOf)) => ({
  claims: claims.length > 0 ? [{ windowKey: 'win-2', claims }] : [],
  ownerByWorkspace: Object.fromEntries(workspaces.map((ws) => [ws, 'win-2']))
})

function show(windowKey: string, before: WindowOwnershipSnapshot, folded: readonly string[]): void {
  Object.assign(window.api.ownership!, {
    windowKey,
    windowKind: windowKey === 'main' ? 'main' : 'workspace'
  })
  setWindowOwnershipSnapshot(before, { hydrated: true })
  useAppStore.setState({ collapsedGroups: new Set(folded), botChatFolds: {} })
}

const from = (windowKey: string, collapsedGroups: string[], more: Partial<WindowFolds> = {}) => ({
  foldsByWindow: { [windowKey]: { collapsedGroups, botChatFolds: {}, ...more } }
})
const folds = () => [...useAppStore.getState().collapsedGroups].toSorted()

beforeEach(() => {
  vi.stubGlobal('api', { ownership: {}, ui: { set: async () => {} } })
  useAppStore.setState({
    groupBy: 'repo',
    projectGroups: [group('outer', null), group('inner', 'outer')],
    repos: [repo('app', 'outer'), repo('api', 'inner')],
    worktreesByRepo: { app: [worktree('app::/a')], api: [worktree('api::/b'), worktree('api::/c')] }
  })
})

afterEach(() => {
  stopReceivingBotFolds()
  snapshotBotFolderHandoff(undefined)
  useAppStore.setState(initial, true)
  setWindowOwnershipSnapshot({ claims: [], ownerByWorkspace: {} }, { hydrated: false })
  publishBots([])
  vi.unstubAllGlobals()
  localStorage.clear()
})

it('folds what is new to an open window as it was, and leaves what is not there alone', () => {
  show('win-2', owned([]), [])
  const away = 'project-group:somewhere-else'
  applyOwnershipSnapshot({
    ...owned([WS.inner]),
    ...from('main', ['project:repo:api', 'project-group:outer', 'projects-section', away])
  })

  expect(folds()).toEqual(['project-group:outer', 'project:repo:api'])
})

it('keeps the state of a heading the window already has', () => {
  show('win-2', owned([WS.inner]), ['project-group:inner'])
  applyOwnershipSnapshot({
    ...owned([WS.inner, WS.inner2]),
    ...from('main', ['project-group:outer', 'project:repo:api'])
  })

  expect(folds()).toEqual(['project-group:inner'])
})

it.each([
  { changed: 'folded', main: [], other: ALL_FOLDED },
  { changed: 'opened', main: ALL_FOLDED, other: [] }
])('comes home as it was $changed in the other window', ({ main, other }) => {
  show('main', owned(Object.values(WS)), main)
  applyOwnershipSnapshot({ ...owned([]), ...from('win-2', other) })

  expect(folds()).toEqual(other.toSorted())
})

it("takes each item's folds from the window it left, not an old copy in another", () => {
  const claimOfBot = (botId: string): WindowClaim => ({
    kind: 'bot',
    hostId: 'local',
    botId,
    homeWorkspaceKey: `folder:${botId}-home`
  })
  const chat = (botId: string) => botChatFoldKey('local', botId, 'one')
  const homes = { x: 'local|folder:x-home', y: 'local|folder:y-home' }
  const before = {
    claims: [
      { windowKey: 'win-b', claims: [claimOf(WS.outer), claimOfBot('x')] },
      { windowKey: 'win-a', claims: [claimOf(WS.inner), claimOf(WS.inner2), claimOfBot('y')] }
    ],
    ownerByWorkspace: {
      [WS.outer]: 'win-b',
      [homes.x]: 'win-b',
      [WS.inner]: 'win-a',
      [WS.inner2]: 'win-a',
      [homes.y]: 'win-a'
    }
  }
  const row = (identity: string) => `lineage:${identity}`
  show('main', before, [])
  applyOwnershipSnapshot({
    ...owned([]),
    foldsByWindow: {
      'win-b': {
        collapsedGroups: ['project-group:inner', row(WS.inner), row(WS.outer)],
        botChatFolds: { [chat('x')]: 'open', [chat('y')]: 'open' }
      },
      'win-a': {
        collapsedGroups: ['project:repo:app', 'project:repo:api', row(homes.x)],
        botChatFolds: { [chat('x')]: 'folded', [chat('y')]: 'folded' }
      }
    }
  })

  expect(folds()).toEqual([row(WS.outer), 'project:repo:api'].toSorted())
  expect(useAppStore.getState().botChatFolds).toEqual({
    [chat('x')]: 'open',
    [chat('y')]: 'folded'
  })
})

it('changes nothing for what leaves, or before the window knows what it holds', () => {
  show('main', owned([]), ['project-group:outer'])
  applyOwnershipSnapshot({ ...owned([WS.inner]), ...from('main', ['project-group:outer']) })
  expect(folds()).toEqual(['project-group:outer'])

  setWindowOwnershipSnapshot(owned([WS.outer]), { hydrated: false })
  applyOwnershipSnapshot({ ...owned([]), ...from('win-2', ALL_FOLDED) })
  expect(folds()).toEqual(['project-group:outer'])
})

it("brings a subtree's, a row's and its chats' folds home without folding a shared ancestor", async () => {
  vi.stubGlobal('navigator', { locks: { request: async (_: string, run: () => boolean) => run() } })
  const { layout } = returnCrew()
  layout.folders = layout.folders.filter(({ id }) => id !== 'other')
  layout.folders[0]!.keys.push('local/resident')
  localStorage.setItem(BOT_FOLDER_KEY, JSON.stringify(layout))
  const chats = {
    [botChatFoldKey('local', 'crew', 'one')]: 'folded',
    [botChatFoldKey('local', 'other', 'two')]: 'folded'
  } as const
  applyOwnershipSnapshot({
    ...owned([]),
    ...from(
      'win-2',
      ['bot-folder:team', 'bot-folder:backend', 'bot-folder:api', 'lineage:folder:crew-home'],
      { botChatFolds: chats }
    )
  })

  await vi.waitFor(() =>
    expect(readBotFolders().map(({ id, folded }) => [id, folded])).toEqual([
      ['team', false],
      ['backend', true],
      ['api', true]
    ])
  )
  expect(folds()).toEqual(['lineage:folder:crew-home'])
  expect(useAppStore.getState().botChatFolds).toEqual({
    [botChatFoldKey('local', 'crew', 'one')]: 'folded'
  })
})

function returnCrew() {
  publishBots([bot('crew'), bot('resident')])
  useAppStore.setState({ folderWorkspaces: [home('crew'), home('resident')] })
  const folder = (id: string, keys: string[]) => ({ id, name: id, folded: false, keys })
  const layout = {
    folders: [
      folder('team', ['folder:backend']),
      folder('backend', ['folder:api']),
      folder('api', ['local/crew']),
      folder('other', ['local/resident'])
    ],
    loose: []
  }
  localStorage.setItem(BOT_FOLDER_KEY, JSON.stringify(layout))
  show(
    'main',
    owned(
      [HOME],
      [{ kind: 'bot', hostId: 'local', botId: 'crew', homeWorkspaceKey: 'folder:crew-home' }]
    ),
    []
  )
  const arrival = {
    ...owned([]),
    ...from('win-2', ['bot-folder:team', 'bot-folder:backend', 'bot-folder:api'])
  }
  return { layout, arrival }
}

const teamFolder = () => readBotFolders().find(({ id }) => id === 'team')!
const foldedBotFolders = () =>
  readBotFolders()
    .filter(({ folded }) => folded)
    .map(({ id }) => id)
const foldsById = () => Object.fromEntries(readBotFolders().map(({ id, folded }) => [id, folded]))

it.each(['before', 'after', 'both leave', 'reveal', 'reveal joined'])(
  'shares an inherited fold with a joined member unless still held open for reveal (%s)',
  (order) => {
    const { layout, arrival } = returnCrew()
    const second = 'local|folder:reviewer-home'
    publishBots([bot('crew'), bot('resident'), bot('reviewer')])
    layout.folders.find(({ id }) => id === 'api')!.keys.push('local/reviewer')
    localStorage.setItem(BOT_FOLDER_KEY, JSON.stringify(layout))
    show('main', owned([HOME, second]), [])

    const writes = queueFolderWrites()
    const reveal = order.startsWith('reveal')
    const finish = reveal ? startBotFolderReveal('local/crew', () => true) : undefined
    applyOwnershipSnapshot({ ...owned([second]), foldsByWindow: arrival.foldsByWindow })
    applyOwnershipSnapshot({ ...arrival, ...from('win-2', []) })
    const published = readBotFolderHandoff(undefined, readBotFolders())
    if (order === 'before') {
      writes.shift()!()
    }
    if (order !== 'reveal joined') {
      applyOwnershipSnapshot(owned(order === 'both leave' ? [HOME, second] : [HOME]))
    }
    finish?.(false)
    if (order !== 'before') {
      writes.shift()!()
    }
    expect(foldedBotFolders()).toEqual(
      order === 'both leave' || finish ? [] : ['team', 'backend', 'api']
    )
    if (reveal) {
      expect([...published]).toEqual([])
    }
  }
)

it.each(['found', 'cancelled'] as const)(
  'holds an open path across a failed arrival until the deferred reveal is %s',
  async (outcome) => {
    const { layout, arrival } = returnCrew()
    publishBots([bot('crew'), { ...bot('backup'), folderWorkspaceId: 'crew-home' }])
    layout.folders.push({ id: 'backup', name: 'Backup', folded: false, keys: ['local/backup'] })
    localStorage.setItem(BOT_FOLDER_KEY, JSON.stringify(layout))
    const writes = queueFolderWrites()
    applyOwnershipSnapshot({
      ...arrival,
      ...from('win-2', [
        'bot-folder:team',
        'bot-folder:backend',
        'bot-folder:api',
        'bot-folder:backup'
      ])
    })

    writes.shift()!('lock')
    const finish = startBotFolderReveal('local/crew', () => true)
    await vi.waitFor(() => expect(writes).toHaveLength(1))
    writes.shift()!()
    expect(foldedBotFolders()).toEqual(['backup'])

    finish(outcome === 'found')
    await vi.waitFor(() => expect(writes).toHaveLength(1))
    writes.shift()!()
    expect(foldedBotFolders()).toEqual(
      outcome === 'found' ? ['backup'] : ['team', 'backend', 'api', 'backup']
    )
  }
)

it('takes a saved ancestor missed by the mirror but excludes a click after departure', () => {
  const { layout } = returnCrew()
  layout.folders.find(({ id }) => id === 'backend')!.folded = true
  layout.folders.find(({ id }) => id === 'api')!.keys.push('local/resident')
  layout.folders.pop()
  localStorage.setItem(BOT_FOLDER_KEY, JSON.stringify(layout))
  const writes = queueFolderWrites()
  const moved = from('main', ['bot-folder:team'], { botFolderHandoffId: 'before:1:1' })
  toggleBotFolder(readBotFolders().find(({ id }) => id === 'api')!)
  writes.shift()!()
  expect(foldedBotFolders()).toEqual(['backend', 'api'])
  show('win-2', owned([]), [])
  applyOwnershipSnapshot({ ...owned([HOME]), ...moved })
  expect(folds()).toEqual(['bot-folder:backend'])
})

it('keeps a locally held ancestor and takes pending choices only for the arriving branch', () => {
  const { layout } = returnCrew()
  const resident = 'local|folder:resident-home'
  layout.folders.find(({ id }) => id === 'team')!.keys.push('local/resident')
  layout.folders.find(({ id }) => id === 'other')!.keys = []
  layout.folders.find(({ id }) => id === 'api')!.folded = true
  localStorage.setItem(BOT_FOLDER_KEY, JSON.stringify(layout))
  const writes = queueFolderWrites()
  const mirror = observeFolderMirror()
  show('main', owned([resident]), [])
  for (const folder of readBotFolders().filter(({ id }) => id === 'backend' || id === 'api')) {
    toggleBotFolder(folder)
  }
  show('win-2', owned([resident]), ['bot-folder:team'])
  applyOwnershipSnapshot({
    ...owned([HOME, resident]),
    ...from('main', mirror.handoff())
  })
  writes.shift()!()
  writes.shift()!()
  expect(folds()).toEqual(['bot-folder:backend', 'bot-folder:team'])
})

it('carries the final open choice across an intervening write of the first click', async () => {
  returnCrew()
  show('main', owned([]), [])
  const writes = queueFolderWrites()
  const mirror = observeFolderMirror()
  const team = readBotFolders().find(({ id }) => id === 'team')!
  toggleBotFolder(team)
  toggleBotFolder(team)
  await Promise.resolve()
  const pending = mirror.pending()
  const arrival = { ...owned([HOME]), ...from('main', mirror.handoff()) }
  writes.shift()!()
  expect(foldedBotFolders()).toEqual(['team'])
  show('win-2', owned([]), [])
  applyOwnershipSnapshot(arrival)
  writes.shift()!()
  expect(folds()).toEqual([])
  expect(pending).toEqual([['team', false]])
  expect(foldedBotFolders()).toEqual([])
})

it('ignores a pending fold withdrawn by a successful reveal even if the native mirror is stale', async () => {
  const { arrival } = returnCrew()
  const writes = queueFolderWrites()
  const mirror = observeFolderMirror()
  const finish = startBotFolderReveal('local/crew', () => true)
  applyOwnershipSnapshot(arrival)
  writes.shift()!()
  const outgoing = from('main', mirror.handoff())
  finish(true)
  await vi.waitFor(() => expect(writes).toHaveLength(1))
  writes.shift()!()
  show('win-2', owned([]), [])
  applyOwnershipSnapshot({ ...owned([HOME]), ...outgoing })
  expect(folds()).toEqual([])
})

function publishStorageEvent() {
  const key = `${BOT_FOLDER_KEY}.handoff`
  window.dispatchEvent(new StorageEvent('storage', { key, newValue: localStorage.getItem(key) }))
}

it('rolls back the removed preview when an unrelated publication has already replaced it', () => {
  returnCrew()
  const key = `${BOT_FOLDER_KEY}.handoff`
  const folders = readBotFolders()
  shareBotFolderFolds(folders, new Map([['team', { folded: true }]]))
  show('win-2', owned([]), [])
  applyOwnershipSnapshot({ ...owned([HOME]), ...from('main', [], { botFolderHandoffId: 'late' }) })
  expect(folds()).toEqual(['bot-folder:team'])
  const oldValue = localStorage.getItem(key)
  shareBotFolderFolds(folders, new Map())
  shareBotFolderFolds(folders, new Map([['other', { folded: true }]]))
  window.dispatchEvent(new StorageEvent('storage', { key, oldValue, newValue: null }))
  expect(folds()).toEqual([])
})

it('follows two departures independently through an unrelated workspace leaving', () => {
  returnCrew()
  const resident = 'local|folder:resident-home'
  const folders = readBotFolders()
  shareBotFolderFolds(folders, new Map([['team', { folded: true }]]))
  snapshotBotFolderHandoff('first')
  show('win-2', owned([WS.inner]), [])
  applyOwnershipSnapshot({
    ...owned([WS.inner, HOME]),
    ...from('main', [], { botFolderHandoffId: 'first' })
  })
  expect(folds()).toEqual(['bot-folder:team'])
  applyOwnershipSnapshot({
    ...owned([WS.inner, HOME, resident]),
    ...from('main', [], { botFolderHandoffId: 'second' })
  })
  applyOwnershipSnapshot(owned([HOME, resident]))

  // Main's first click failed. The second departure's fold arrived after ownership.
  shareBotFolderFolds(folders, new Map(), new Map([['other', true]]))
  snapshotBotFolderHandoff('second')
  shareBotFolderFolds(folders, new Map())
  publishStorageEvent()
  expect(folds()).toEqual(['bot-folder:other'])
})

it('reverts a preview when main restarts before recording the departure', () => {
  returnCrew()
  shareBotFolderFolds(readBotFolders(), new Map([['team', { folded: true }]]))
  show('win-2', owned([]), [])
  applyOwnershipSnapshot({ ...owned([HOME]), ...from('main', [], { botFolderHandoffId: 'late' }) })
  expect(folds()).toEqual(['bot-folder:team'])
  const key = `${BOT_FOLDER_KEY}.handoff`
  const oldValue = localStorage.getItem(key)
  snapshotBotFolderHandoff(undefined)
  window.dispatchEvent(
    new StorageEvent('storage', { key, oldValue, newValue: localStorage.getItem(key) })
  )
  expect(folds()).toEqual([])
  expect(receivingBotFolderOrigins()).toEqual([])
})

it('waits only for the damaged departure when restoring folders from the same session', () => {
  returnCrew()
  const key = `${BOT_FOLDER_KEY}.handoff`
  const transfer = 'session:2'
  const latest = 'session:3'
  const sent = [{ transfer, manual: {} }, { transfer: latest }]
  localStorage.setItem(key, JSON.stringify({ sent, latest }))
  show('win-2', owned([HOME]), [])
  restoreBotFolderOrigins([
    ['backend', 'session:1'],
    ['team', transfer],
    ['api', latest]
  ])
  expect(receivingBotFolderOrigins()).toEqual([['team', transfer]])
  shareBotFolderFolds(readBotFolders(), new Map(), new Map([['team', true]]))
  snapshotBotFolderHandoff(transfer)
  publishStorageEvent()
  expect(folds()).toEqual(['bot-folder:team'])
})

it.each([false, true])('waits for the native fold to commit (reload %s)', (reload) => {
  const { layout } = returnCrew()
  show('win-2', owned([]), [])
  applyOwnershipSnapshot({
    ...owned([HOME]),
    ...from('main', ['bot-folder:team'], {
      botFolderHandoffId: 'late',
      pendingBotFolderFolds: [['team', true]]
    })
  })
  if (reload) {
    const pending = receivingBotFolderOrigins()
    stopReceivingBotFolds()
    restoreBotFolderOrigins(pending)
  }
  expect(folds()).toEqual([])
  const oldValue = localStorage.getItem(BOT_FOLDER_KEY)
  layout.folders[0]!.folded = true
  const newValue = JSON.stringify(layout)
  // After reload, a second click has already reopened the main folder before the first event arrives.
  localStorage.setItem(BOT_FOLDER_KEY, reload ? oldValue! : newValue)
  window.dispatchEvent(new StorageEvent('storage', { key: BOT_FOLDER_KEY, oldValue, newValue }))
  expect(folds()).toEqual(['bot-folder:team'])
})

it('preserves the local fold when shared edits add a resident before reconciliation', () => {
  const { layout } = returnCrew()
  const resident = 'local|folder:resident-home'
  shareBotFolderFolds(readBotFolders(), new Map([['team', { folded: true }]]))
  show('win-2', owned([resident]), [])
  applyOwnershipSnapshot({
    ...owned([resident, HOME]),
    ...from('main', [], { botFolderHandoffId: 'late' })
  })
  expect(folds()).toEqual(['bot-folder:team'])
  layout.folders[0]!.keys.push('local/resident')
  layout.folders.at(-1)!.keys = []
  localStorage.setItem(BOT_FOLDER_KEY, JSON.stringify(layout))
  snapshotBotFolderHandoff('late')
  shareBotFolderFolds(readBotFolders(), new Map())
  publishStorageEvent()
  expect(folds()).toEqual(['bot-folder:team'])
})

it('resumes an inherited close when the branch returns before the pop-out sees its release', async () => {
  const { arrival } = returnCrew()
  vi.stubGlobal('navigator', { locks: { request: async (_: string, run: () => boolean) => run() } })
  const finish = startBotFolderReveal('local/crew', () => true)
  applyOwnershipSnapshot(arrival)
  applyOwnershipSnapshot({ ...owned([HOME]), ...from('main', [], { botFolderHandoffId: 'out' }) })
  applyOwnershipSnapshot({
    ...owned([]),
    ...from('win-2', ['bot-folder:team'], { botFolderOrigins: [['team', 'out']] })
  })
  expect(foldedBotFolders()).toEqual([])
  finish(false)
  await vi.waitFor(() => expect(foldedBotFolders()).toEqual(['team']))
})

it('does not save a relayed click when the original write fails on return to main', async () => {
  returnCrew()
  show('main', owned([]), [])
  const writes = queueFolderWrites()
  toggleBotFolder(readBotFolders()[0]!)
  applyOwnershipSnapshot({ ...owned([HOME]), ...from('main', [], { botFolderHandoffId: 'out' }) })
  applyOwnershipSnapshot({
    ...owned([]),
    ...from('win-2', ['bot-folder:team'], { botFolderOrigins: [['team', 'out']] })
  })
  writes.shift()!('lock')
  for (const write of writes) {
    write()
  }
  await Promise.resolve()
  expect(foldedBotFolders()).toEqual([])
})

it('drops a failed manual choice even when main saw the move before the destination', async () => {
  returnCrew()
  show('main', owned([]), [])
  const writes = queueFolderWrites()
  const mirror = observeFolderMirror()
  toggleBotFolder(teamFolder())
  const onward = {
    ...owned([HOME]),
    ...from('main', mirror.handoff(), { botFolderHandoffId: 'rejected' })
  }
  applyOwnershipSnapshot(onward)
  writes.shift()!('lock')
  await vi.waitFor(() => expect(mirror.handoff()).toEqual([]))
  show('win-2', owned([]), [])
  applyOwnershipSnapshot(onward)
  expect(folds()).toEqual([])
})

it('does not reclose an open path after adding another bot in the arriving workspace', async () => {
  const { arrival } = returnCrew()
  publishBots([bot('crew'), { ...bot('backup'), folderWorkspaceId: 'crew-home' }])
  const writes = queueFolderWrites()
  const finish = startBotFolderReveal('local/crew', () => true)
  applyOwnershipSnapshot(arrival)
  writes.shift()!()
  const api = readBotFolders().find(({ id }) => id === 'api')!
  const adding = saveFolders((layout) =>
    applyBotFolderAction(layout, {
      id: api.id,
      action: { kind: 'add', folder: api },
      name: api.name,
      appearance: api,
      chosen: ['local/backup'],
      order: [],
      unfoldsHere: false
    })
  )
  writes.shift()!()
  await expect(adding).resolves.toBe(true)
  finish(false)
  await vi.waitFor(() => expect(writes).toHaveLength(1))
  writes.shift()!()
  expect(readBotFolders().find(({ id }) => id === 'api')?.keys).toContain('local/backup')
  expect(foldedBotFolders()).toEqual([])
})

it.each([true, false])(
  'resumes a close before the bot list hydrates (pagehide=%s)',
  async (orderly) => {
    returnCrew()
    const group = { id: 'reloaded', name: 'Group', keys: ['local/crew'] }
    localStorage.setItem(BOT_FOLDER_KEY, JSON.stringify({ folders: [group] }))
    vi.stubGlobal('navigator', {
      locks: { request: async (_: string, run: () => boolean) => run() }
    })
    const finish = startBotFolderReveal('local/crew', () => true)
    applyOwnershipSnapshot({ ...owned([]), ...from('win-2', ['bot-folder:reloaded']) })
    expect(foldedBotFolders()).toEqual([])
    if (orderly) {
      window.dispatchEvent(new Event('pagehide'))
    }
    // A renderer can read the pending close and die before the storage lock becomes available.
    expect(takeDeferredCloses(owned([])).map(({ id }) => id)).toEqual(['reloaded'])
    publishBots([])
    setWindowOwnershipSnapshot(owned([]), { hydrated: false })
    applyOwnershipSnapshot(owned([]))
    finish(false)
    await vi.waitFor(() => expect(foldedBotFolders()).toEqual(['reloaded']))
  }
)

it('passes a deferred fold to the next window without seeding it on the phone', () => {
  const { arrival } = returnCrew()
  const writes = queueFolderWrites()
  const mirror = observeFolderMirror()
  const finish = startBotFolderReveal('local/crew', () => true)
  applyOwnershipSnapshot(arrival)
  writes.shift()!()
  expect(foldedBotFolders()).toEqual([])
  expect(mirror.phone()).toEqual([])
  const onward = {
    claims: [{ windowKey: 'win-3', claims: [claimOf(HOME)] }],
    ownerByWorkspace: { [HOME]: 'win-3' },
    ...from('main', mirror.handoff(), { botFolderHandoffId: 'onward' })
  }
  applyOwnershipSnapshot(onward)
  finish(false)
  show('win-3', owned([]), [])
  applyOwnershipSnapshot(onward)
  expect(folds()).toEqual(['bot-folder:api', 'bot-folder:backend', 'bot-folder:team'])
  expect(foldedBotFolders()).toEqual([])
})

it('reconciles only the arriving branch when the first broadcast precedes hydration', () => {
  const { layout } = returnCrew()
  const resident = 'local|folder:resident-home'
  layout.folders[0]!.keys.push('local/resident')
  layout.folders.find(({ id }) => id === 'api')!.folded = true
  localStorage.setItem(BOT_FOLDER_KEY, JSON.stringify(layout))
  show('win-2', owned([]), ['bot-folder:team', 'bot-folder:backend'])
  setWindowOwnershipSnapshot(owned([]), { hydrated: false })
  applyOwnershipSnapshot({
    ...owned([HOME, resident]),
    ...from('main', ['bot-folder:backend'], { departedWorkspaces: [HOME] })
  })
  expect(folds()).toEqual(['bot-folder:api', 'bot-folder:team'])
})

it('does not combine a deferred fold with a second stay by one member of the original move', async () => {
  const { layout, arrival } = returnCrew()
  const second = 'local|folder:resident-home'
  layout.folders[0]!.keys.push('local/resident')
  localStorage.setItem(BOT_FOLDER_KEY, JSON.stringify(layout))
  show('main', owned([HOME, second]), [])
  const writes = queueFolderWrites()
  const finish = startBotFolderReveal('local/crew', () => true)
  applyOwnershipSnapshot(arrival)
  writes.shift()!()
  applyOwnershipSnapshot(owned([second]))
  applyOwnershipSnapshot({ ...owned([]), ...from('win-2', []) })
  finish(false)
  await vi.waitFor(() => expect(writes).toHaveLength(1))
  writes.shift()!()
  expect(foldedBotFolders()).toEqual(['backend', 'api'])
})

it.each(['lock', 'write', 'success'] as const)(
  'retries an inherited fold with an interleaved explicit toggle: %s',
  async (outcome) => {
    const { arrival } = returnCrew()
    const writes = queueFolderWrites()
    applyOwnershipSnapshot(arrival)
    writes.shift()!('lock')

    toggleBotFolder(teamFolder())
    writes.shift()!(outcome === 'success' ? undefined : outcome)
    if (outcome === 'success') {
      expect(teamFolder().folded).toBe(true)
      toggleBotFolder(teamFolder())
      writes.shift()!()
    }
    applyOwnershipSnapshot(arrival)

    await vi.waitFor(() => expect(writes).toHaveLength(1))
    writes.shift()!()
    expect(foldedBotFolders()).toEqual(
      outcome === 'success' ? ['backend', 'api'] : ['team', 'backend', 'api']
    )
  }
)

it('supersedes clicks from a previous stay when the whole branch returns', () => {
  const { layout, arrival } = returnCrew()
  layout.folders[0]!.folded = true
  localStorage.setItem(BOT_FOLDER_KEY, JSON.stringify(layout))
  show('main', owned([]), [])
  const writes = queueFolderWrites()
  toggleBotFolder(readBotFolders()[0]!)
  applyOwnershipSnapshot(owned([HOME]))
  applyOwnershipSnapshot(arrival)
  writes.shift()!()
  writes.shift()!()
  expect(foldedBotFolders()).toEqual(['team', 'backend', 'api'])
})

it.each([1, 2])('keeps each click target behind an arrival (%i queued)', (clicks) => {
  const { arrival } = returnCrew()
  const writes = queueFolderWrites()
  const team = readBotFolders().find(({ id }) => id === 'team')!
  applyOwnershipSnapshot(arrival)
  for (let i = 0; i < clicks; i++) {
    toggleBotFolder(team)
  }
  writes.shift()!()
  writes.shift()!()
  expect(foldedBotFolders()).toEqual(['team', 'backend', 'api'])
  if (clicks === 2) {
    writes.shift()!()
    expect(foldedBotFolders()).toEqual(['backend', 'api'])
  }
})

it('keeps the second click when both the arrival and first click fail before a retry', async () => {
  const { arrival } = returnCrew()
  const writes = queueFolderWrites()
  const mirror = observeFolderMirror()
  const team = readBotFolders().find(({ id }) => id === 'team')!
  applyOwnershipSnapshot(arrival)
  toggleBotFolder(team)
  toggleBotFolder(team)
  writes.shift()!('write')
  writes.shift()!('lock')
  applyOwnershipSnapshot(arrival)
  await vi.waitFor(() => expect(writes).toHaveLength(2))
  expect(mirror.handoff()).toEqual(['bot-folder:backend', 'bot-folder:api'])
  expect(mirror.phone()).toEqual([])
  writes.shift()!()
  writes.shift()!()
  expect(foldedBotFolders()).toEqual(['backend', 'api'])
})

it('preserves an eligible arrival while a manual fold write is still queued', async () => {
  const { arrival } = returnCrew()
  const writes = queueFolderWrites()
  applyOwnershipSnapshot(arrival)
  toggleBotFolder(teamFolder())

  writes.shift()!()
  expect(foldedBotFolders()).toEqual(['team', 'backend', 'api'])
  writes.shift()!('write')
  await vi.waitFor(() => expect(hasPendingBotFolderToggle('team')).toBe(false))
  expect(foldedBotFolders()).toEqual(['team', 'backend', 'api'])
})

it.each(['child reparented', 'arrival left again'])(
  'revalidates a queued folder arrival when %s',
  (change) => {
    const writes = queueFolderWrites()
    const { layout, arrival } = returnCrew()
    applyOwnershipSnapshot(arrival)
    const folded = change === 'child reparented'
    if (folded) {
      layout.folders[0]!.keys.push('folder:other')
      localStorage.setItem(BOT_FOLDER_KEY, JSON.stringify(layout))
    } else {
      applyOwnershipSnapshot(owned([HOME]))
    }
    writes.shift()!()

    expect(readBotFolders().map(({ id, folded }) => [id, folded])).toEqual([
      ['team', false],
      ['backend', folded],
      ['api', folded],
      ['other', false]
    ])
  }
)

it.each(['lock', 'write'] as const)(
  'retries a failed %s without a second ownership event',
  async (failure) => {
    const { arrival } = returnCrew()
    const mirror = observeFolderMirror()
    const writes = queueFolderWrites()
    applyOwnershipSnapshot(arrival)
    writes.shift()!(failure)
    expect(foldedBotFolders()).toEqual([])
    expect(mirror.phone()).toEqual([])
    expect(mirror.handoff()).toEqual(['bot-folder:team', 'bot-folder:backend', 'bot-folder:api'])
    await vi.waitFor(() => expect(writes).toHaveLength(1))
    writes.shift()!()
    expect(foldedBotFolders()).toEqual(['team', 'backend', 'api'])
    await vi.waitFor(() => expect(mirror.phone()).toEqual(['team', 'backend', 'api']))
  }
)

it.each([
  { choice: 'opens', folded: false },
  { choice: 'folds', folded: true }
])('keeps retrying other folders after the user $choice one', async ({ folded }) => {
  const { layout, arrival } = returnCrew()
  layout.folders.find(({ id }) => id === 'team')!.folded = folded
  localStorage.setItem(BOT_FOLDER_KEY, JSON.stringify(layout))
  const snapshot = folded
    ? { ...arrival, ...from('win-2', ['bot-folder:backend', 'bot-folder:api']) }
    : arrival
  const writes = queueFolderWrites()
  applyOwnershipSnapshot(snapshot)
  writes.shift()!('write')
  toggleBotFolder(teamFolder())
  writes.shift()!()
  expect(teamFolder().folded).toBe(!folded)
  toggleBotFolder(teamFolder())
  writes.shift()!()
  expect(teamFolder().folded).toBe(folded)
  await vi.waitFor(() => expect(writes).toHaveLength(1))
  writes.shift()!()
  await vi.waitFor(() =>
    expect(foldsById()).toEqual({ team: folded, backend: true, api: true, other: false })
  )
})

it.each(['queued save', 'retry after failure'])(
  'preserves a new parent outside the original handoff on %s',
  async (attempt) => {
    const { layout, arrival } = returnCrew()
    layout.folders.push({ id: 'destination', name: 'Destination', folded: true, keys: [] })
    localStorage.setItem(BOT_FOLDER_KEY, JSON.stringify(layout))
    const writes = queueFolderWrites()
    if (attempt === 'retry after failure') {
      applyOwnershipSnapshot(arrival)
      writes.shift()!('lock')
    }
    const moved = saveFolders((current) =>
      moveToFolder(current, ['folder:backend'], { folder: 'destination' })
    )
    if (attempt === 'queued save') {
      applyOwnershipSnapshot(arrival)
    }
    writes.shift()!()
    await expect(moved).resolves.toBe(true)
    await vi.waitFor(() => expect(writes).toHaveLength(1))
    writes.shift()!()

    const byId = foldsById()
    expect(byId).toEqual({ team: false, backend: true, api: true, other: false, destination: true })
    expect(readBotFolders().find(({ id }) => id === 'destination')?.keys).toEqual([
      'folder:backend'
    ])
  }
)
