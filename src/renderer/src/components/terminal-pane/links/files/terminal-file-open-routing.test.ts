import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store'
import { makeFolderWorkspace } from '@/store/folder-workspaces/folder-workspace.test-fixture'
import { PATH_OUTSIDE_ALLOWED_DIRECTORIES } from '../../../../../../shared/file-access/local-file-access'
import { statUserOpenedPath } from '@/lib/files/access/user-opened-local-path'
import { resolveHostWorkspaceFile } from '@/lib/files/open/terminal-host-workspace-file'
import { resolveKnownWorktreeRootPathLink } from './terminal-worktree-path-link'
import { openDetectedFolder } from './terminal-folder-open'
import { openTerminalHtmlFileInBrowser } from './terminal-file-link-browser-open'
import { openLinkedFileInEditor } from './terminal-file-link-editor-open'
import {
  downloadAndOpenRemoteTerminalFile,
  runTerminalFileDownload
} from './terminal-remote-file-download-open'
import { openDetectedFilePath } from './terminal-file-open-routing'

vi.mock('@/lib/files/access/user-opened-local-path', () => ({ statUserOpenedPath: vi.fn() }))
vi.mock('@/lib/files/open/terminal-host-workspace-file', async (orig) => {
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
  runTerminalFileDownload: vi.fn(async () => undefined)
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

describe('openDetectedFilePath confineTo invariants', () => {
  it('skips worktree-root switching and host cross-workspace resolution, refusing outside-worktree errors', async () => {
    vi.mocked(statUserOpenedPath).mockRejectedValue(new Error(PATH_OUTSIDE_ALLOWED_DIRECTORIES))
    const onContainmentRefused = vi.fn()
    const onOpenFailure = vi.fn()

    openDetectedFilePath('/srv/bots/cos/link.html', null, null, {
      worktreeId: 'folder:fw-remote',
      worktreePath: '/srv/bots/cos',
      runtimeEnvironmentId: 'paired-studio',
      confineTo: { worktreeId: 'folder:fw-remote', worktreePath: '/srv/bots/cos' },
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
    expect(runTerminalFileDownload).not.toHaveBeenCalled()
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
      confineTo: { worktreeId: 'folder:fw-cos', worktreePath: '/bots/cos' },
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
      confineTo: { worktreeId: 'folder:fw-cos', worktreePath: '/bots/cos' },
      onContainmentRefused
    })
    await flush()

    vi.mocked(statUserOpenedPath).mockResolvedValueOnce({
      isDirectory: false,
      escapesWorktree: true
    })
    openDetectedFilePath('/bots/cos/symlink-reveal.pdf', null, null, {
      worktreeId: 'folder:fw-cos',
      worktreePath: '/bots/cos',
      runtimeEnvironmentId: null,
      confineTo: { worktreeId: 'folder:fw-cos', worktreePath: '/bots/cos' },
      downloadAndReveal: true,
      onContainmentRefused
    })
    await flush()

    expect(onContainmentRefused).toHaveBeenNthCalledWith(1, 'outside-worktree')
    expect(onContainmentRefused).toHaveBeenNthCalledWith(2, 'is-directory')
    expect(onContainmentRefused).toHaveBeenNthCalledWith(3, 'outside-worktree')
    expect(runTerminalFileDownload).not.toHaveBeenCalled()
    expect(openDetectedFolder).not.toHaveBeenCalled()
    expect(openTerminalHtmlFileInBrowser).not.toHaveBeenCalled()
    expect(openLinkedFileInEditor).not.toHaveBeenCalled()
  })

  it('dispatches downloadOnly as save and downloadAndReveal as reveal', async () => {
    vi.mocked(statUserOpenedPath).mockResolvedValue({ isDirectory: false, escapesWorktree: false })
    const path = '/srv/bots/cos/report.pdf'
    const baseDeps = {
      worktreeId: 'folder:fw-remote',
      worktreePath: '/srv/bots/cos',
      runtimeEnvironmentId: 'paired-studio',
      confineTo: { worktreeId: 'folder:fw-remote', worktreePath: '/srv/bots/cos' }
    }

    openDetectedFilePath(path, null, null, { ...baseDeps, downloadOnly: true })
    await flush()
    expect(runTerminalFileDownload).toHaveBeenCalledWith(
      'save',
      expect.anything(),
      path,
      expect.objectContaining({ isDirectory: false })
    )

    openDetectedFilePath(path, null, null, { ...baseDeps, downloadAndReveal: true })
    await flush()
    expect(runTerminalFileDownload).toHaveBeenCalledWith(
      'reveal',
      expect.anything(),
      path,
      expect.objectContaining({ isDirectory: false })
    )
  })
})
