import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store'
import { makeFolderWorkspace } from '@/store/folder-workspaces/folder-workspace.test-fixture'
import { createGlobalSettingsFixture } from '#shared/settings/global-settings-test-fixture'
import type { ShellOpenRemoteMappedLocalResult } from '#shared/shell/opening/shell-open-types'
import { PATH_OUTSIDE_ALLOWED_DIRECTORIES } from '#shared/file-access/local-file-access'
import { statUserOpenedPath } from '@/lib/files/access/user-opened-local-path'
import {
  findPathFromTerminalCwd,
  resolveHostWorkspaceFile
} from '@/lib/files/open/terminal-host-workspace-file'
import { activateAndRevealWorktree } from '@/lib/workspace/activation/worktree-activation'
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
vi.mock('@/lib/files/open/terminal-host-workspace-file', async (orig) => {
  const actual = await orig<Record<string, unknown>>()
  return {
    ...actual,
    findPathFromTerminalCwd: vi.fn(async () => null),
    resolveHostWorkspaceFile: vi.fn(async () => null)
  }
})
vi.mock('@/lib/workspace/activation/worktree-activation', () => ({
  activateAndRevealWorkspace: vi.fn(),
  activateAndRevealWorktree: vi.fn()
}))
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

    expect(onContainmentRefused).toHaveBeenNthCalledWith(1, 'outside-worktree')
    expect(onContainmentRefused).toHaveBeenNthCalledWith(2, 'is-directory')
    expect(downloadRemoteTerminalFile).not.toHaveBeenCalled()
    expect(openDetectedFolder).not.toHaveBeenCalled()
    expect(openTerminalHtmlFileInBrowser).not.toHaveBeenCalled()
    expect(openLinkedFileInEditor).not.toHaveBeenCalled()
  })
})

describe('openDetectedFilePath remote path mapping precedence', () => {
  const openRemoteMappedLocalPath = vi.fn<() => Promise<ShellOpenRemoteMappedLocalResult>>()

  beforeEach(() => {
    vi.stubGlobal('window', { api: { shell: { openRemoteMappedLocalPath } } })
    useAppStore.setState({
      settings: createGlobalSettingsFixture({
        remotePathMappings: [
          {
            id: 'srv-project',
            hostId: 'runtime:paired-studio',
            hostPrefix: '/srv/bots',
            localPrefix: '/Users/me/bots',
            openLocallyByDefault: true
          }
        ]
      })
    })
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('resolves paired relative terminal links against live terminal cwd before applying remote path mappings', async () => {
    vi.mocked(findPathFromTerminalCwd).mockResolvedValueOnce('/srv/bots/cos/sub/report.txt')
    openRemoteMappedLocalPath.mockResolvedValueOnce({
      status: 'opened',
      localPath: '/Users/me/bots/cos/sub/report.txt'
    })

    openDetectedFilePath('/srv/bots/cos/report.txt', null, null, {
      worktreeId: 'folder:fw-remote',
      worktreePath: '/srv/bots/cos',
      runtimeEnvironmentId: 'paired-studio',
      terminalHandle: 'term-1',
      relativeLinkPath: 'report.txt',
      relativeLinkCwd: '/srv/bots/cos'
    })
    await flush()

    expect(findPathFromTerminalCwd).toHaveBeenCalledTimes(1)
    expect(openRemoteMappedLocalPath).toHaveBeenCalledWith({
      hostId: 'runtime:paired-studio',
      remotePath: '/srv/bots/cos/sub/report.txt',
      mode: 'open',
      requireDefaultEnabled: true
    })
  })

  it('switches workspace for a known remote worktree root instead of opening the mapped local folder', async () => {
    vi.mocked(resolveKnownWorktreeRootPathLink).mockReturnValueOnce({
      id: 'folder:fw-remote',
      path: '/srv/bots/cos',
      executionHostId: 'runtime:paired-studio'
    })

    openDetectedFilePath('/srv/bots/cos', null, null, {
      worktreeId: 'folder:fw-remote',
      worktreePath: '/srv/bots/cos',
      runtimeEnvironmentId: 'paired-studio'
    })
    await flush()

    expect(activateAndRevealWorktree).toHaveBeenCalledWith('folder:fw-remote', {
      executionHostId: 'runtime:paired-studio'
    })
    expect(openRemoteMappedLocalPath).not.toHaveBeenCalled()
  })

  it('keeps Download & open with default app (openWithSystemDefault) on the remote route even when openLocallyByDefault is enabled', async () => {
    vi.mocked(statUserOpenedPath).mockResolvedValueOnce({
      isDirectory: false,
      escapesWorktree: false
    })

    openDetectedFilePath('/srv/bots/cos/report.docx', null, null, {
      worktreeId: 'folder:fw-remote',
      worktreePath: '/srv/bots/cos',
      runtimeEnvironmentId: 'paired-studio',
      openWithSystemDefault: true
    })
    await flush()

    expect(openRemoteMappedLocalPath).not.toHaveBeenCalled()
    expect(downloadAndOpenRemoteTerminalFile).toHaveBeenCalledTimes(1)
  })

  it('skips automatic local open and delegates to the remote route when live terminal cwd lookup fails', async () => {
    vi.mocked(findPathFromTerminalCwd).mockRejectedValueOnce(new Error('lookup timeout'))
    vi.mocked(resolveHostWorkspaceFile).mockResolvedValueOnce({
      kind: 'host',
      absolutePath: '/srv/bots/cos/sub/report.txt',
      worktreeId: 'folder:fw-remote',
      worktreePath: '/srv/bots/cos',
      executionHostId: 'runtime:paired-studio',
      isDirectory: false
    })

    openDetectedFilePath('/srv/bots/cos/report.txt', null, null, {
      worktreeId: 'folder:fw-remote',
      worktreePath: '/srv/bots/cos',
      runtimeEnvironmentId: 'paired-studio',
      terminalHandle: 'term-1',
      relativeLinkPath: 'report.txt',
      relativeLinkCwd: '/srv/bots/cos'
    })
    await flush()

    expect(findPathFromTerminalCwd).toHaveBeenCalledTimes(1)
    expect(openRemoteMappedLocalPath).not.toHaveBeenCalled()
    expect(resolveHostWorkspaceFile).toHaveBeenCalled()
  })

  it('falls back cleanly to the remote open flow when openLocallyByDefault is enabled and the local copy is missing', async () => {
    openRemoteMappedLocalPath.mockResolvedValueOnce({
      status: 'not-found',
      localPath: '/Users/me/bots/cos/report.txt'
    })
    vi.mocked(resolveHostWorkspaceFile).mockResolvedValueOnce({
      kind: 'host',
      absolutePath: '/srv/bots/cos/report.txt',
      worktreeId: 'folder:fw-remote',
      worktreePath: '/srv/bots/cos',
      executionHostId: 'runtime:paired-studio',
      isDirectory: false
    })

    openDetectedFilePath('/srv/bots/cos/report.txt', null, null, {
      worktreeId: 'folder:fw-remote',
      worktreePath: '/srv/bots/cos',
      runtimeEnvironmentId: 'paired-studio'
    })
    await flush()

    expect(openRemoteMappedLocalPath).toHaveBeenCalledTimes(1)
    expect(openLinkedFileInEditor).toHaveBeenCalledTimes(1)
  })
})
