import { mkdir, mkdtemp, realpath, rename, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterEach, expect, it, vi } from 'vitest'
import { hostWorktreeTarget } from '../../../shared/worktree/host-qualified-identity'
import { Store } from '../../persistence/loading-store/store'
import { makeTerminalTab, TEST_LEAF_1 } from '../../persistence/persistence-session-fixtures'
import {
  closeTestStores,
  createSqliteTestStore,
  makeRepo,
  readPersistedStateJson
} from '../../persistence/persistence-test-harness'
import { OrcaRuntimeService } from '../orca-runtime'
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
      tabOrder: [join(newPath, 'sub', 'b.txt'), siblingWithSamePrefix, 'shell', movedServerB],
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

class FailedStartRuntime extends OrcaRuntimeService {
  failStart(paneKey: string): void {
    this.showRestoredPaneStart(paneKey, { failed: new Error('Working directory does not exist') })
  }
}

it("starts the located folder's failed panes in the new folder", async () => {
  sandbox = await realpath(await mkdtemp(join(tmpdir(), 'orca-project-move-')))
  const oldPath = join(sandbox, 'proj')
  const newPath = join(sandbox, 'moved')
  await mkdir(oldPath)
  const store = createSqliteTestStore(Store, { dataFile: join(sandbox, 'profile', 'data.json') })
  const runtime = new FailedStartRuntime(store)
  store.addRepo(makeRepo({ id: 'proj', kind: 'folder', path: oldPath }))
  const oldRoot = `proj::${oldPath}`
  store.patchWorkspaceSession({
    tabsByWorktree: {
      [oldRoot]: [makeTerminalTab({ id: 'failed', worktreeId: oldRoot, ptyId: null })]
    }
  })
  runtime.failStart(`failed:${TEST_LEAF_1}`)
  runtime.failStart(`elsewhere:${TEST_LEAF_1}`)
  const start = vi.spyOn(runtime, 'ensureRestoredPaneStarted').mockResolvedValue(null)
  await rename(oldPath, newPath)
  await runtime.updateProjectHostSetup({ setupId: 'proj', updates: { path: newPath } })
  expect(start.mock.calls).toEqual([
    [
      { worktreeId: `proj::${newPath}`, tabId: 'failed', leafId: TEST_LEAF_1 },
      { byLayoutCommand: true }
    ]
  ])
})
