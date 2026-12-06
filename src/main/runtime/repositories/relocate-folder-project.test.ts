import { mkdir, mkdtemp, realpath, rename, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterEach, expect, it, vi } from 'vitest'
import { hostWorktreeTarget } from '../../../shared/worktree/host-qualified-identity'
import { Store } from '../../persistence/loading-store/store'
import { makeTerminalTab } from '../../persistence/persistence-session-fixtures'
import {
  closeTestStores,
  createSqliteTestStore,
  makeRepo,
  readPersistedStateJson
} from '../../persistence/persistence-test-harness'
import { OrcaRuntimeService } from '../orca-runtime'
import { committingSpawn } from '../terminal/layout/bind-first-pane.test-fixture'
import { ownedEditorFileId } from '../../../shared/workspace-session/workspace-session-pane-ownership'
import { migrateWorkspaceSessionWorktreeIdentity } from '../../persistence/tracking-repos/worktree-identity-session-migration'

let sandbox: string

afterEach(async () => {
  await closeTestStores()
  await rm(sandbox, { recursive: true, force: true })
})

it('moves all folder workspace identities and their tabs together or none of them', async () => {
  sandbox = await realpath(await mkdtemp(join(tmpdir(), 'orca-project-move-')))
  const dataFile = join(sandbox, 'profile', 'data.json')
  const oldPath = join(sandbox, 'old')
  const newPath = join(sandbox, 'new')
  const blockedPath = join(sandbox, 'blocked')
  await mkdir(oldPath)
  await mkdir(blockedPath)
  const store = createSqliteTestStore(Store, { dataFile })
  const runtime = new OrcaRuntimeService(store)
  const repo = makeRepo({ id: 'folder', kind: 'folder', path: oldPath })
  store.addRepo(repo)
  const oldRoot = `folder::${oldPath}`
  const newRoot = `folder::${newPath}`
  const suffix = '::workspace:12345678-1234-4234-8234-123456789abc'
  const target = (id: string) => hostWorktreeTarget({ id, hostId: 'local' })
  store.setWorktreeMeta(target(oldRoot), { displayName: 'Root' })
  store.setWorktreeMeta(target(oldRoot + suffix), { displayName: 'Extra' })
  store.setWorktreeMeta(target(`folder::${blockedPath}${suffix}`), { comment: 'Keep me' })
  const tab = (worktreeId: string, id: string) =>
    makeTerminalTab({ id, worktreeId, ptyId: `pty-${id}` })
  store.patchWorkspaceSession({
    tabsByWorktree: {
      [oldRoot]: [tab(oldRoot, 'root-tab')],
      [oldRoot + suffix]: [tab(oldRoot + suffix, 'extra-tab')]
    }
  })
  await rename(oldPath, newPath)
  const locate = (path: string) =>
    runtime.updateProjectHostSetup({ setupId: 'folder', updates: { path } })
  await store.flushPendingOrThrowAsync()
  const before = readPersistedStateJson(dataFile)
  await expect(locate(blockedPath)).rejects.toThrow(/overwriting saved state/)
  expect(store.getWorktreeMeta(oldRoot)?.displayName).toBe('Root')
  await store.flushPendingOrThrowAsync()
  expect(readPersistedStateJson(dataFile)).toBe(before)

  expect(await locate(newPath)).toMatchObject({
    repo: { id: 'folder', path: newPath },
    setup: { id: 'folder', path: newPath }
  })
  await store.flushPendingOrThrowAsync()
  await closeTestStores()
  const restored = createSqliteTestStore(Store, { dataFile })
  expect(restored.getRepos()).toMatchObject([{ id: 'folder', path: newPath }])
  expect(restored.getProjectHostSetups()).toMatchObject([{ id: 'folder', path: newPath }])
  expect(restored.getWorktreeMetaForHost(newRoot, 'local')).toMatchObject({
    displayName: 'Root',
    priorWorktreeIds: [oldRoot]
  })
  expect(restored.getWorktreeMetaForHost(newRoot + suffix, 'local')).toMatchObject({
    displayName: 'Extra',
    priorWorktreeIds: [oldRoot + suffix]
  })
  expect(restored.getWorktreeMetaForHost(oldRoot, 'local')).toBeUndefined()
  expect(restored.getWorktreeMetaForHost(oldRoot + suffix, 'local')).toBeUndefined()
  expect(restored.getWorkspaceSession().tabsByWorktree).toEqual({
    [newRoot]: [expect.objectContaining({ id: 'root-tab', worktreeId: newRoot })],
    [newRoot + suffix]: [expect.objectContaining({ id: 'extra-tab', worktreeId: newRoot + suffix })]
  })
})

it('moves saved paths inside the folder to its new location and leaves other paths', async () => {
  sandbox = await realpath(await mkdtemp(join(tmpdir(), 'orca-project-move-')))
  const dataFile = join(sandbox, 'profile', 'data.json')
  const oldPath = join(sandbox, 'proj')
  const newPath = join(sandbox, 'moved')
  const siblingWithSamePrefix = join(sandbox, 'project', 'o.txt')
  await mkdir(oldPath)
  const store = createSqliteTestStore(Store, { dataFile })
  const runtime = new OrcaRuntimeService(store)
  store.addRepo(makeRepo({ id: 'folder', kind: 'folder', path: oldPath }))
  const oldRoot = `folder::${oldPath}`
  const newRoot = `folder::${newPath}`
  const openFile = (filePath: string, dirtyDraftContent?: string) => ({
    filePath,
    relativePath: 'b.txt',
    worktreeId: oldRoot,
    language: 'plaintext',
    ...(dirtyDraftContent ? { dirtyDraftContent } : {})
  })
  const browserTab = (url: string) => ({
    id: 'browser',
    worktreeId: oldRoot,
    url,
    title: 'Page',
    loading: false,
    faviconUrl: null,
    canGoBack: false,
    canGoForward: false,
    loadError: null,
    createdAt: 1
  })
  const browserPage = (id: string, url: string) => ({
    ...browserTab(url),
    id,
    workspaceId: 'browser'
  })
  const insideUrl = pathToFileURL(join(oldPath, 'page.html')).href
  const siblingUrl = pathToFileURL(join(sandbox, 'project', 'page.html')).href
  const dirUrl = (root: string) => `${pathToFileURL(join(root, 'sub')).href}/?#f`
  const ownedB = (root: string, path: string) =>
    ownedEditorFileId(join(path, 'sub', 'b.txt'), root, null)
  const serverFile = { ...openFile(join(oldPath, 'sub', 'b.txt')), runtimeEnvironmentId: 'server' }
  const serverB = ownedEditorFileId(serverFile.filePath, oldRoot, 'server')
  const movedServerB = ownedEditorFileId(serverFile.filePath, newRoot, 'server')
  const editorTab = (id: string) => ({
    id,
    entityId: id,
    groupId: 'group',
    worktreeId: oldRoot,
    contentType: 'editor' as const,
    label: 'b.txt',
    customLabel: null,
    color: null,
    sortOrder: 0,
    createdAt: 1
  })
  const taskId = '::workspace:12345678-1234-4234-8234-123456789abc'
  const taskFolder = (root: string) => ({
    taskFolderRoot: join(root, '.worktrees', 'task'),
    taskFolderMembers: [
      {
        memberId: 'api',
        displayName: 'api',
        kind: 'git' as const,
        sourcePath: join(sandbox, 'project', 'api'),
        checkoutPath: join(root, '.worktrees', 'task', 'api'),
        relativePath: 'api',
        gitdirPath: join(sandbox, 'project', 'api', '.git', 'worktrees', 'api')
      },
      {
        memberId: 'docs',
        displayName: 'docs',
        kind: 'folder' as const,
        sourcePath: join(root, 'docs'),
        checkoutPath: join(root, '.worktrees', 'task', 'docs'),
        relativePath: 'docs'
      }
    ]
  })
  store.setWorktreeMeta(hostWorktreeTarget({ id: oldRoot + taskId, hostId: 'local' }), {
    displayName: 'Task',
    ...taskFolder(oldPath)
  })
  store.patchWorkspaceSession({
    browserTabsByWorktree: { [oldRoot]: [browserTab(insideUrl)] },
    browserPagesByWorkspace: {
      browser: [
        browserPage('inside', insideUrl),
        browserPage('sibling', siblingUrl),
        browserPage('web', 'https://example.com/proj/page.html'),
        browserPage('dir', dirUrl(oldPath))
      ]
    },
    tabsByWorktree: {
      [oldRoot]: [
        {
          ...makeTerminalTab({ id: 'shell', worktreeId: oldRoot }),
          startupCwd: join(oldPath, 'sub')
        }
      ]
    },
    openFilesByWorktree: {
      [oldRoot]: [
        openFile(join(oldPath, 'sub', 'b.txt'), 'unsaved'),
        openFile(siblingWithSamePrefix),
        serverFile,
        openFile(join(oldPath, 'c.txt'), 'old draft'),
        openFile(join(newPath, 'c.txt'), 'new draft')
      ]
    },
    activeFileIdByWorktree: { [oldRoot]: ownedB(oldRoot, oldPath) },
    unifiedTabs: { [oldRoot]: [editorTab(ownedB(oldRoot, oldPath)), editorTab(serverB)] },
    tabGroups: {
      [oldRoot]: [
        {
          id: 'group',
          worktreeId: oldRoot,
          activeTabId: ownedB(oldRoot, oldPath),
          tabOrder: [join(oldPath, 'sub', 'b.txt'), siblingWithSamePrefix, 'shell', serverB],
          recentTabIds: [ownedB(oldRoot, oldPath), serverB]
        }
      ]
    }
  })
  const spellingOnly = migrateWorkspaceSessionWorktreeIdentity(
    store.getWorkspaceSession(),
    oldRoot,
    newRoot
  )
  expect(spellingOnly?.openFilesByWorktree?.[newRoot][0].filePath).toBe(
    join(oldPath, 'sub', 'b.txt')
  )
  expect(spellingOnly?.activeFileIdByWorktree?.[newRoot]).toBe(ownedB(oldRoot, oldPath))
  await rename(oldPath, newPath)
  await runtime.updateProjectHostSetup({ setupId: 'folder', updates: { path: newPath } })
  await store.flushPendingOrThrowAsync()
  await closeTestStores()
  const restored = createSqliteTestStore(Store, { dataFile })
  expect(restored.getWorktreeMetaForHost(newRoot + taskId, 'local')).toEqual(
    expect.objectContaining(taskFolder(newPath))
  )
  const session = restored.getWorkspaceSession()
  expect(session.openFilesByWorktree?.[newRoot]).toEqual([
    {
      filePath: join(newPath, 'sub', 'b.txt'),
      relativePath: 'b.txt',
      worktreeId: newRoot,
      language: 'plaintext',
      dirtyDraftContent: 'unsaved'
    },
    {
      filePath: siblingWithSamePrefix,
      relativePath: 'b.txt',
      worktreeId: newRoot,
      language: 'plaintext'
    },
    { ...serverFile, worktreeId: newRoot },
    {
      filePath: join(oldPath, 'c.txt'),
      relativePath: 'b.txt',
      worktreeId: newRoot,
      language: 'plaintext',
      dirtyDraftContent: 'old draft'
    },
    {
      filePath: join(newPath, 'c.txt'),
      relativePath: 'b.txt',
      worktreeId: newRoot,
      language: 'plaintext',
      dirtyDraftContent: 'new draft'
    }
  ])
  expect(session.activeFileIdByWorktree?.[newRoot]).toBe(ownedB(newRoot, newPath))
  expect(session.unifiedTabs?.[newRoot]).toMatchObject([
    { id: ownedB(newRoot, newPath), entityId: ownedB(newRoot, newPath), worktreeId: newRoot },
    { id: movedServerB, entityId: movedServerB, worktreeId: newRoot }
  ])
  const restoredServerFile = session.openFilesByWorktree?.[newRoot].find(
    (file) => file.runtimeEnvironmentId
  )
  expect(
    ownedEditorFileId(
      restoredServerFile!.filePath,
      newRoot,
      restoredServerFile!.runtimeEnvironmentId
    )
  ).toBe(session.unifiedTabs?.[newRoot][1].entityId)
  expect(session.tabGroups?.[newRoot]).toEqual([
    {
      id: 'group',
      worktreeId: newRoot,
      activeTabId: ownedB(newRoot, newPath),
      tabOrder: [ownedB(newRoot, newPath), siblingWithSamePrefix, 'shell', movedServerB],
      recentTabIds: [ownedB(newRoot, newPath), movedServerB]
    }
  ])
  expect(session.tabsByWorktree[newRoot][0].startupCwd).toBe(join(newPath, 'sub'))
  const movedUrl = pathToFileURL(join(newPath, 'page.html')).href
  expect(session.browserTabsByWorktree?.[newRoot].map((tab) => tab.url)).toEqual([movedUrl])
  expect(session.browserPagesByWorkspace?.browser.map((page) => page.url)).toEqual([
    movedUrl,
    siblingUrl,
    'https://example.com/proj/page.html',
    dirUrl(newPath)
  ])
})

it("moves a file another workspace shows, except onto that project's open file", async () => {
  sandbox = await realpath(await mkdtemp(join(tmpdir(), 'orca-project-move-')))
  const dataFile = join(sandbox, 'profile', 'data.json')
  const oldPath = join(sandbox, 'old')
  const newPath = join(sandbox, 'new')
  await mkdir(oldPath)
  const store = createSqliteTestStore(Store, { dataFile })
  const runtime = new OrcaRuntimeService(store)
  store.addRepo(makeRepo({ id: 'folder', kind: 'folder', path: oldPath }))
  store.addRepo(makeRepo({ id: 'parent', kind: 'folder', path: sandbox }))
  const oldRoot = `folder::${oldPath}`
  const newRoot = `folder::${newPath}`
  const parent = `parent::${sandbox}`
  const file = (filePath: string, worktreeId: string) => ({
    filePath,
    relativePath: 'x.txt',
    worktreeId,
    language: 'plaintext'
  })
  const openTab = (tabId: string, filePath: string, worktreeId: string) =>
    store.applyLayoutCommand(
      {
        type: 'openEditorTab',
        workspace: parent,
        tabId,
        fileId: filePath,
        contentType: 'editor',
        ...(worktreeId === parent
          ? { file: file(filePath, parent) }
          : { view: { view: { mode: 'edit' }, file: file(filePath, worktreeId) } })
      },
      ['local']
    )
  store.patchWorkspaceSession({
    openFilesByWorktree: { [oldRoot]: [file(join(newPath, 'taken.txt'), oldRoot)] }
  })
  await openTab('placed', join(oldPath, 'a.txt'), oldRoot)
  await openTab('blocked', join(oldPath, 'taken.txt'), oldRoot)
  await openTab('own', join(oldPath, 'own.txt'), parent)
  await rename(oldPath, newPath)
  await runtime.updateProjectHostSetup({ setupId: 'folder', updates: { path: newPath } })

  const entityIds = (target: Store) =>
    target.getWorkspaceSession().unifiedTabs?.[parent]?.map((tab) => [tab.id, tab.entityId])
  const expected = [
    ['placed', ownedEditorFileId(join(newPath, 'a.txt'), newRoot, null)],
    ['blocked', join(oldPath, 'taken.txt')],
    ['own', join(oldPath, 'own.txt')]
  ]
  expect(entityIds(store)).toEqual(expected)
  expect(store.getHeldLayouts('local')?.[parent]?.views).toEqual({
    placed: { view: { mode: 'edit' }, file: file(join(newPath, 'a.txt'), newRoot) },
    blocked: { view: { mode: 'edit' }, file: file(join(oldPath, 'taken.txt'), newRoot) }
  })
  await store.flushPendingOrThrowAsync()
  await closeTestStores()
  expect(entityIds(createSqliteTestStore(Store, { dataFile }))?.[0]).toEqual(expected[0])
})

it('moves a draft only another workspace shows when the app restarted before the move', async () => {
  sandbox = await realpath(await mkdtemp(join(tmpdir(), 'orca-project-move-')))
  const dataFile = join(sandbox, 'profile', 'data.json')
  const oldPath = join(sandbox, 'old')
  const newPath = join(sandbox, 'new')
  await mkdir(oldPath)
  const oldRoot = `folder::${oldPath}`
  const newRoot = `folder::${newPath}`
  const extra = '::workspace:12345678-1234-4234-8234-123456789abc'
  const parent = `parent::${sandbox}`
  const other = `other::${join(sandbox, 'other')}`
  const at = (name: string) => join(oldPath, name)
  const file = (name: string, worktreeId: string, dirtyDraftContent?: string) => ({
    filePath: at(name),
    relativePath: name,
    worktreeId,
    language: 'plaintext',
    ...(dirtyDraftContent ? { dirtyDraftContent } : {})
  })
  let store = createSqliteTestStore(Store, { dataFile })
  store.addRepo(makeRepo({ id: 'folder', kind: 'folder', path: oldPath }))
  store.addRepo(makeRepo({ id: 'parent', kind: 'folder', path: sandbox }))
  store.addRepo(makeRepo({ id: 'other', kind: 'folder', path: join(sandbox, 'other') }))
  store.setWorktreeMeta(hostWorktreeTarget({ id: oldRoot + extra, hostId: 'local' }), {
    displayName: 'Extra'
  })
  const open = (tabId: string, name: string, owner: string, fileId = at(name)) =>
    store.applyLayoutCommand(
      {
        type: 'openEditorTab',
        workspace: parent,
        tabId,
        fileId,
        contentType: 'editor',
        ...(owner === parent
          ? { file: file(name, parent) }
          : { view: { view: { mode: 'edit' }, file: file(name, owner) } })
      },
      ['local']
    )
  await open('own', 'own.txt', parent)
  await open(at('a.txt'), 'a.txt', oldRoot)
  await open('claimed', 'claimed.txt', oldRoot)
  await open('theirs', 'claimed.txt', other, ownedEditorFileId(at('claimed.txt'), other, null))
  await open('shared', 'shared.txt', oldRoot)
  await open('siblings', 'siblings.txt', oldRoot)
  await open('ssh', 'ssh.txt', oldRoot)
  const opened = store.getWorkspaceSession().tabGroups![parent]![0]!
  const groupBefore = { ...opened, activeTabId: at('a.txt'), recentTabIds: ['own', at('a.txt')] }
  store.patchWorkspaceSession({
    tabGroups: { [parent]: [groupBefore] },
    activeFileIdByWorktree: { [parent]: at('own.txt') },
    openFilesByWorktree: {
      ...store.getWorkspaceSession().openFilesByWorktree,
      [oldRoot]: [
        file('a.txt', oldRoot, 'typed'),
        ...['own.txt', 'claimed.txt', 'shared.txt', 'siblings.txt', 'ssh.txt'].map((name) =>
          file(name, oldRoot)
        )
      ],
      [oldRoot + extra]: [file('siblings.txt', oldRoot + extra)],
      [other]: [file('claimed.txt', other), file('shared.txt', other)]
    }
  })
  store.patchWorkspaceSession(
    { openFilesByWorktree: { 'far::/far': [file('ssh.txt', 'far::/far')] } },
    'ssh:far'
  )
  const before = store.getWorkspaceSession()
  await store.flushPendingOrThrowAsync()
  await closeTestStores()

  store = createSqliteTestStore(Store, { dataFile })
  expect(store.getHeldLayouts('local')?.[parent]).toBeUndefined()
  await rename(oldPath, newPath)
  await new OrcaRuntimeService(store).updateProjectHostSetup({
    setupId: 'folder',
    updates: { path: newPath }
  })
  await store.flushPendingOrThrowAsync()
  await closeTestStores()

  const session = createSqliteTestStore(Store, { dataFile }).getWorkspaceSession()
  const movedId = (name: string) => ownedEditorFileId(join(newPath, name), newRoot, null)
  const movedTabId = (id: string) => (id === at('a.txt') ? movedId('a.txt') : id)
  expect(session.unifiedTabs?.[parent]?.map((tab) => [tab.id, tab.entityId])).toEqual([
    ['own', at('own.txt')],
    [movedId('a.txt'), movedId('a.txt')],
    ['claimed', movedId('claimed.txt')],
    ['theirs', ownedEditorFileId(at('claimed.txt'), other, null)],
    ['shared', at('shared.txt')],
    ['siblings', at('siblings.txt')],
    ['ssh', at('ssh.txt')]
  ])
  expect(session.tabGroups?.[parent]).toEqual([
    {
      ...groupBefore,
      activeTabId: movedId('a.txt'),
      tabOrder: groupBefore.tabOrder.map(movedTabId),
      recentTabIds: groupBefore.recentTabIds.map(movedTabId)
    }
  ])
  expect(session.activeFileIdByWorktree?.[parent]).toBe(at('own.txt'))
  expect(session.openFilesByWorktree?.[newRoot]?.[0]).toMatchObject({
    filePath: join(newPath, 'a.txt'),
    dirtyDraftContent: 'typed'
  })
  expect(session.openFilesByWorktree?.[other]).toEqual(before.openFilesByWorktree?.[other])
})

it('moves a folder into its parent and keeps a hidden frontmatter preference', async () => {
  sandbox = await realpath(await mkdtemp(join(tmpdir(), 'orca-project-move-')))
  const dataFile = join(sandbox, 'profile', 'data.json')
  const parentPath = join(sandbox, 'parent')
  const oldPath = join(parentPath, 'old')
  await mkdir(oldPath, { recursive: true })
  const store = createSqliteTestStore(Store, { dataFile })
  const runtime = new OrcaRuntimeService(store)
  store.addRepo(makeRepo({ id: 'folder', kind: 'folder', path: oldPath }))
  const oldRoot = `folder::${oldPath}`
  const newRoot = `folder::${parentPath}`
  store.patchWorkspaceSession({
    openFilesByWorktree: {
      [oldRoot]: [
        {
          filePath: join(oldPath, 'a.md'),
          relativePath: 'a.md',
          worktreeId: oldRoot,
          language: 'markdown'
        }
      ]
    },
    markdownFrontmatterVisible: { [join(oldPath, 'a.md')]: false }
  })
  await rename(oldPath, join(sandbox, 'moving'))
  await rm(parentPath, { recursive: true })
  await rename(join(sandbox, 'moving'), parentPath)
  await runtime.updateProjectHostSetup({ setupId: 'folder', updates: { path: parentPath } })
  await store.flushPendingOrThrowAsync()
  await closeTestStores()
  const session = createSqliteTestStore(Store, { dataFile }).getWorkspaceSession()
  expect(session.openFilesByWorktree?.[newRoot]?.map((file) => file.filePath)).toEqual([
    join(parentPath, 'a.md')
  ])
  expect(session.markdownFrontmatterVisible).toEqual({ [join(parentPath, 'a.md')]: false })
})

class PaneStartRuntime extends OrcaRuntimeService {
  startStatusOf(paneKey: string) {
    return this.paneStartStatuses.peek(paneKey)?.status
  }
}

it("starts only the located folder's failed panes, in the new folder", async () => {
  sandbox = await realpath(await mkdtemp(join(tmpdir(), 'orca-project-move-')))
  const oldPath = join(sandbox, 'proj')
  const newPath = join(sandbox, 'moved')
  const otherPath = join(sandbox, 'other')
  await mkdir(oldPath)
  const store = createSqliteTestStore(Store, { dataFile: join(sandbox, 'profile', 'data.json') })
  const runtime = new PaneStartRuntime(store)
  store.addRepo(makeRepo({ id: 'proj', kind: 'folder', path: oldPath }))
  store.addRepo(makeRepo({ id: 'other', kind: 'folder', path: otherPath }))
  const oldRoot = `proj::${oldPath}`
  const otherRoot = `other::${otherPath}`
  store.setWorktreeMeta(hostWorktreeTarget({ id: oldRoot, hostId: 'local' }), {
    displayName: 'Root'
  })
  const pane = (worktreeId: string, tabId: string, digit: string, ptyId: string | null) => ({
    worktreeId,
    tabId,
    leafId: `${digit.repeat(8)}-1111-4111-8111-111111111111`,
    ptyId
  })
  const unbound = pane(oldRoot, 'unbound', '1', null)
  const dead = pane(oldRoot, 'dead', '2', `${oldRoot}@@dead`)
  const live = pane(oldRoot, 'live', '3', `${oldRoot}@@live`)
  const idle = pane(oldRoot, 'idle', '4', `${oldRoot}@@idle`)
  const elsewhere = pane(otherRoot, 'elsewhere', '5', `${otherRoot}@@dead`)
  const tabsOf = (panes: (typeof dead)[]) =>
    panes.map(({ tabId, worktreeId, ptyId }) => makeTerminalTab({ id: tabId, worktreeId, ptyId }))
  store.patchWorkspaceSession({
    tabsByWorktree: {
      [oldRoot]: tabsOf([unbound, dead, live, idle]),
      [otherRoot]: tabsOf([elsewhere])
    },
    terminalLayoutsByTabId: Object.fromEntries(
      [unbound, dead, live, idle, elsewhere].map(({ tabId, leafId, ptyId }) => [
        tabId,
        {
          root: { type: 'leaf' as const, leafId },
          activeLeafId: leafId,
          expandedLeafId: null,
          ptyIdsByLeafId: ptyId ? { [leafId]: ptyId } : {}
        }
      ])
    )
  })
  const spawn = vi.fn(async (args: { tabId?: string; cwd?: string; sessionId?: string }) => {
    if (args.cwd !== newPath) {
      throw new Error('terminal_pane_owner_unverified')
    }
    return { id: args.sessionId! }
  })
  runtime.setPtyController({
    spawn: committingSpawn(runtime, spawn),
    write: () => true,
    kill: () => true,
    getForegroundProcess: async () => null
  })
  await rename(oldPath, newPath)
  const failed = [unbound, dead, live, elsewhere]
  for (const target of failed) {
    await expect(runtime.ensureRestoredPaneStarted(target)).rejects.toThrow(
      'terminal_pane_owner_unverified'
    )
  }
  runtime.registerPty(live.ptyId!, oldRoot, null, live)
  spawn.mockClear()

  await runtime.updateProjectHostSetup({ setupId: 'proj', updates: { path: newPath } })

  await vi.waitFor(() =>
    expect(failed.map(({ tabId, leafId }) => runtime.startStatusOf(`${tabId}:${leafId}`))).toEqual([
      undefined,
      undefined,
      undefined,
      'failed'
    ])
  )
  expect(spawn).toHaveBeenCalledTimes(2)
  expect(spawn).toHaveBeenCalledWith(expect.objectContaining({ tabId: 'unbound', cwd: newPath }))
  expect(spawn).toHaveBeenCalledWith(
    expect.objectContaining({ tabId: 'dead', cwd: newPath, sessionId: dead.ptyId })
  )
})
