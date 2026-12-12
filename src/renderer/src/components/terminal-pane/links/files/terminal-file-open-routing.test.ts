import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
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

    openDetectedFilePath('/srv/repo-b/report.html', null, null, {
      worktreeId: 'folder:fw-remote',
      worktreePath: '/srv/bots/cos',
      runtimeEnvironmentId: 'paired-studio',
      sourceTabId: 'tab-chat'
    })
    await flush()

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

  it('omits placementWorkspaceId when a remote HTML link stays in the clicked workspace', async () => {
    vi.mocked(resolveHostWorkspaceFile).mockResolvedValueOnce({
      kind: 'host',
      absolutePath: '/srv/bots/cos/report.html',
      worktreeId: 'folder:fw-remote',
      worktreePath: '/srv/bots/cos',
      executionHostId: 'runtime:paired-studio',
      isDirectory: false
    })

    openDetectedFilePath('/srv/bots/cos/report.html', null, null, {
      worktreeId: 'folder:fw-remote',
      worktreePath: '/srv/bots/cos',
      runtimeEnvironmentId: 'paired-studio',
      sourceTabId: 'tab-chat'
    })
    await flush()

    expect(openTerminalHtmlFileInBrowser).toHaveBeenCalledTimes(1)
    expect(
      vi.mocked(openTerminalHtmlFileInBrowser).mock.calls[0]?.[0]?.placementWorkspaceId
    ).toBeUndefined()
  })

  it('forwards explicitDestination editor to resolveHostWorkspaceFile', async () => {
    vi.mocked(resolveHostWorkspaceFile).mockResolvedValueOnce({
      kind: 'host',
      absolutePath: '/srv/repo-b/shot.png',
      worktreeId: 'wt-repo-b',
      worktreePath: '/srv/repo-b',
      executionHostId: 'runtime:paired-studio',
      isDirectory: false
    })

    openDetectedFilePath('/srv/repo-b/shot.png', null, null, {
      worktreeId: 'folder:fw-remote',
      worktreePath: '/srv/bots/cos',
      runtimeEnvironmentId: 'paired-studio',
      sourceTabId: 'tab-chat',
      explicitDestination: 'editor'
    })
    await flush()

    expect(resolveHostWorkspaceFile).toHaveBeenCalledWith(
      expect.anything(),
      '/srv/repo-b/shot.png',
      expect.objectContaining({ explicitDestination: 'editor' })
    )
    expect(openLinkedFileInEditor).toHaveBeenCalledTimes(1)
  })
})
