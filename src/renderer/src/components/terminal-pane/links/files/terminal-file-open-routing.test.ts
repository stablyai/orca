import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createGlobalSettingsFixture } from '../../../../../../shared/settings/global-settings-test-fixture'
import { beginLinkOpenRequest } from '@/lib/links/link-open-request'
import { useAppStore } from '@/store'
import { makeFolderWorkspace } from '@/store/folder-workspaces/folder-workspace.test-fixture'
import { PATH_OUTSIDE_ALLOWED_DIRECTORIES } from '../../../../../../shared/file-access/local-file-access'
import { statUserOpenedPath } from '@/lib/files/access/user-opened-local-path'
import { resolveHostWorkspaceFile } from '../../host-files/terminal-host-workspace-file'
import { resolveKnownWorktreeRootPathLink } from './terminal-worktree-path-link'
import { openDetectedFolder } from './terminal-folder-open'
import { openTerminalHtmlFileInBrowser } from './terminal-file-link-browser-open'
import { openLinkedFileInEditor } from './terminal-file-link-editor-open'
import {
  downloadAndOpenRemoteTerminalFile,
  downloadRemoteTerminalFile
} from './terminal-remote-file-download-open'
import { openDetectedFilePath } from './terminal-file-open-routing'

vi.mock('@/lib/files/access/user-opened-local-path', () => ({ statUserOpenedPath: vi.fn() }))
vi.mock('../../host-files/terminal-host-workspace-file', async (orig) => {
  const actual = await orig<Record<string, unknown>>()
  return { ...actual, resolveHostWorkspaceFile: vi.fn(async () => null) }
})
vi.mock('./terminal-worktree-path-link', async (orig) => {
  const actual = await orig<Record<string, unknown>>()
  return { ...actual, resolveKnownWorktreeRootPathLink: vi.fn(() => null) }
})
vi.mock('./terminal-folder-open', () => ({ openDetectedFolder: vi.fn(async () => undefined) }))
vi.mock('./terminal-file-link-browser-open', () => ({
  openTerminalHtmlFileInBrowser: vi.fn(() => true)
}))
vi.mock('./terminal-file-link-editor-open', () => ({
  isExplicitEditorScopeKept: vi.fn(() => true),
  openLinkedFileInEditor: vi.fn(() => 'tab-1')
}))
vi.mock('./terminal-remote-file-download-open', () => ({
  downloadAndOpenRemoteTerminalFile: vi.fn(async () => true),
  downloadRemoteTerminalFile: vi.fn(async () => true),
  downloadRemoteTerminalFolder: vi.fn(async () => true)
}))

const flush = async (): Promise<void> => {
  await Promise.resolve()
  await Promise.resolve()
  await new Promise((r) => setTimeout(r, 0))
}

const initialState = useAppStore.getState()

beforeEach(() => {
  vi.clearAllMocks()
  useAppStore.setState({
    ...initialState,
    folderWorkspaces: [
      makeFolderWorkspace({ id: 'fw-cos', name: 'CoS', folderPath: '/bots/cos' }),
      makeFolderWorkspace({
        id: 'fw-remote',
        name: 'Remote CoS',
        folderPath: '/srv/bots/cos',
        executionHostId: 'runtime:paired-studio'
      })
    ]
  })
})

afterEach(() => {
  useAppStore.setState(initialState)
})

describe('openDetectedFilePath confineToWorktree invariants', () => {
  it('skips worktree-root switching and host cross-workspace resolution, refusing outside-worktree errors', async () => {
    vi.mocked(statUserOpenedPath).mockRejectedValue(new Error(PATH_OUTSIDE_ALLOWED_DIRECTORIES))
    const onContainmentRefused = vi.fn()
    const onOpenFailure = vi.fn()

    openDetectedFilePath('/srv/bots/cos/link.html', null, null, {
      worktreeId: 'folder:fw-remote',
      worktreePath: '/srv/bots/cos',
      runtimeEnvironmentId: 'paired-studio',
      confineToWorktree: true,
      onContainmentRefused,
      onOpenFailure
    })
    await flush()

    expect(resolveKnownWorktreeRootPathLink).not.toHaveBeenCalled()
    expect(resolveHostWorkspaceFile).not.toHaveBeenCalled()
    expect(onContainmentRefused).toHaveBeenCalledWith('outside-worktree')
    expect(onOpenFailure).not.toHaveBeenCalled()
    expect(openTerminalHtmlFileInBrowser).not.toHaveBeenCalled()
    expect(openLinkedFileInEditor).not.toHaveBeenCalled()
    expect(downloadRemoteTerminalFile).not.toHaveBeenCalled()
    expect(downloadAndOpenRemoteTerminalFile).not.toHaveBeenCalled()
  })

  it('refuses symlink escapes and directories before downloadOnly, folder, browser, or editor routes', async () => {
    const onContainmentRefused = vi.fn()

    vi.mocked(statUserOpenedPath).mockResolvedValueOnce({
      isDirectory: false,
      escapesWorktree: true
    })
    openDetectedFilePath('/bots/cos/symlink.html', null, null, {
      worktreeId: 'folder:fw-cos',
      worktreePath: '/bots/cos',
      runtimeEnvironmentId: null,
      confineToWorktree: true,
      downloadOnly: true,
      onContainmentRefused
    })
    await flush()

    vi.mocked(statUserOpenedPath).mockResolvedValueOnce({
      isDirectory: true,
      escapesWorktree: false
    })
    openDetectedFilePath('/bots/cos/subdir', null, null, {
      worktreeId: 'folder:fw-cos',
      worktreePath: '/bots/cos',
      runtimeEnvironmentId: null,
      confineToWorktree: true,
      onContainmentRefused
    })
    await flush()

    expect(onContainmentRefused).toHaveBeenNthCalledWith(1, 'outside-worktree')
    expect(onContainmentRefused).toHaveBeenNthCalledWith(2, 'is-directory')
    expect(downloadRemoteTerminalFile).not.toHaveBeenCalled()
    expect(openDetectedFolder).not.toHaveBeenCalled()
    expect(openTerminalHtmlFileInBrowser).not.toHaveBeenCalled()
    expect(openLinkedFileInEditor).not.toHaveBeenCalled()
  })
})

describe('openDetectedFilePath cross-workspace HTML preview placement', () => {
  it('passes placementWorkspaceId as the clicked workspace when a remote HTML link lives in another workspace', async () => {
    vi.mocked(resolveHostWorkspaceFile).mockResolvedValueOnce({
      kind: 'host',
      absolutePath: '/srv/repo-b/report.html',
      worktreeId: 'wt-repo-b',
      worktreePath: '/srv/repo-b',
      executionHostId: 'runtime:paired-studio',
      isDirectory: false
    })

    const openInOwnerWindow = vi.fn()
    openDetectedFilePath('/srv/repo-b/report.html', null, null, {
      worktreeId: 'folder:fw-remote',
      worktreePath: '/srv/bots/cos',
      runtimeEnvironmentId: 'paired-studio',
      sourceTabId: 'tab-chat',
      openInOwnerWindow
    })
    await flush()

    expect(openInOwnerWindow).not.toHaveBeenCalled()
    expect(openTerminalHtmlFileInBrowser).toHaveBeenCalledWith(
      expect.objectContaining({
        filePath: '/srv/repo-b/report.html',
        worktreeId: 'wt-repo-b',
        placementWorkspaceId: 'folder:fw-remote',
        fileExecutionHostId: 'runtime:paired-studio',
        clientLocal: false
      })
    )
    expect(openLinkedFileInEditor).not.toHaveBeenCalled()
  })
})

describe('checkpoint-only file diffs', () => {
  it('opens the turn diff when a later turn replaced the file with a directory', async () => {
    vi.mocked(statUserOpenedPath).mockResolvedValueOnce({
      isDirectory: true,
      escapesWorktree: false
    })
    const diffView = {
      diffSource: 'turn' as const,
      turnDiff: { beforeOid: 'a'.repeat(40), afterOid: 'b'.repeat(40) }
    }

    openDetectedFilePath('/bots/cos/a.txt', null, null, {
      worktreeId: 'folder:fw-cos',
      worktreePath: '/bots/cos',
      runtimeEnvironmentId: null,
      explicitDestination: 'editor',
      diffView
    })
    await flush()

    expect(openDetectedFolder).not.toHaveBeenCalled()
    expect(openLinkedFileInEditor).toHaveBeenCalledTimes(1)
    const [file, , , , openedDiffView] = vi.mocked(openLinkedFileInEditor).mock.calls[0]!
    expect(file).toMatchObject({ filePath: '/bots/cos/a.txt', relativePath: 'a.txt' })
    expect(openedDiffView).toEqual(diffView)
  })

  it('opens the turn diff when a later turn deleted the file', async () => {
    vi.mocked(statUserOpenedPath).mockRejectedValueOnce(
      new Error('ENOENT: no such file or directory')
    )
    const diffView = {
      diffSource: 'turn' as const,
      turnDiff: { beforeOid: 'a'.repeat(40), afterOid: 'b'.repeat(40) }
    }

    openDetectedFilePath('/bots/cos/a.txt', null, null, {
      worktreeId: 'folder:fw-cos',
      worktreePath: '/bots/cos',
      runtimeEnvironmentId: null,
      explicitDestination: 'editor',
      diffView
    })
    await flush()

    expect(openLinkedFileInEditor).toHaveBeenCalledTimes(1)
    const [file, , , , openedDiffView] = vi.mocked(openLinkedFileInEditor).mock.calls[0]!
    expect(file).toMatchObject({
      filePath: '/bots/cos/a.txt',
      relativePath: 'a.txt',
      worktreeId: 'folder:fw-cos'
    })
    expect(openedDiffView).toEqual(diffView)
  })
})

describe('file opens in the owning window', () => {
  const openInOwnerWindow = vi.fn(() => true)
  const deps = {
    worktreeId: 'folder:fw-cos',
    worktreePath: '/bots/cos',
    runtimeEnvironmentId: null,
    openInOwnerWindow
  }
  const file = { isDirectory: false, escapesWorktree: false }
  beforeEach(() => {
    vi.mocked(statUserOpenedPath).mockResolvedValue(file)
  })
  afterEach(() => vi.unstubAllGlobals())

  it.each([
    ['notes.md', {}, false, undefined],
    ['report.html', { explicitDestination: 'editor' }, true, 'editor'],
    ['report.html', { browserDestination: 'orca' }, false, 'orca-browser'],
    ['report.html', {}, true, 'orca-browser']
  ] as const)('hands off %s with %j', async (name, options, openLinksInApp, destination) => {
    useAppStore.setState({ settings: createGlobalSettingsFixture({ openLinksInApp }) })
    const filePath = `/bots/cos/${name}`
    openDetectedFilePath(filePath, 3, 2, { ...deps, ...options })
    await flush()
    expect(openInOwnerWindow).toHaveBeenCalledExactlyOnceWith({
      filePath,
      line: 3,
      column: 2,
      ...(destination ? { destination } : {})
    })
    expect(openLinkedFileInEditor).not.toHaveBeenCalled()
    expect(openTerminalHtmlFileInBrowser).not.toHaveBeenCalled()
  })
  it('leaves OS opens, downloads, directories and superseded requests in the sender', async () => {
    const openFilePath = vi.fn(async () => true)
    vi.stubGlobal('window', { api: { shell: { openFilePath } } })
    const path = '/bots/cos/notes.md'
    openDetectedFilePath(path, null, null, { ...deps, openWithSystemDefault: true })
    await flush()
    expect(openFilePath).toHaveBeenCalled()
    openDetectedFilePath(path, null, null, { ...deps, downloadOnly: true })
    await flush()
    expect(downloadRemoteTerminalFile).toHaveBeenCalled()
    vi.mocked(statUserOpenedPath).mockResolvedValueOnce({ ...file, isDirectory: true })
    openDetectedFilePath('/bots/cos/sub', null, null, deps)
    await flush()
    expect(openDetectedFolder).toHaveBeenCalled()
    openDetectedFilePath(path, null, null, deps)
    beginLinkOpenRequest()
    await flush()
    expect(openInOwnerWindow).not.toHaveBeenCalled()
  })
})
