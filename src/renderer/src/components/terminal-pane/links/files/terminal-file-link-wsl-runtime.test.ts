import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store'
import { makeFolderWorkspace } from '@/store/folder-workspaces/folder-workspace.test-fixture'
import { registerWindowsPathAccessEnvironments } from '@/lib/files/os-open/windows-path-access'
import { statUserOpenedPath } from '@/lib/files/access/user-opened-local-path'
import { callHostRoute } from '@/runtime/rpc/calls/host-route-call'
import { statRemoteRuntimeFile } from '@/runtime/files/reads/runtime-file-range-client'
import { toast } from 'sonner'
import {
  getTerminalFileContext,
  getTerminalFileSystemOpenOwnerHostId
} from '../../host-files/terminal-file-path-mapping'
import { buildFileLinkActions } from './terminal-file-link-actions'
import { openDetectedFilePath } from './terminal-file-open-routing'
import { openTerminalHtmlFileInBrowser } from './terminal-file-link-browser-open'
import { openLinkedFileInEditor } from './terminal-file-link-editor-open'

vi.mock('sonner', () => ({ toast: { error: vi.fn() } }))
vi.mock('@/runtime/rpc/calls/host-route-call', () => ({ callHostRoute: vi.fn() }))
vi.mock('@/lib/files/access/user-opened-local-path', () => ({ statUserOpenedPath: vi.fn() }))
vi.mock(import('@/runtime/files/reads/runtime-file-range-client'), async (original) => ({
  ...(await original()),
  statRemoteRuntimeFile: vi.fn()
}))
vi.mock('./terminal-file-link-browser-open', () => ({
  openTerminalHtmlFileInBrowser: vi.fn(() => true)
}))
vi.mock('./terminal-file-link-editor-open', () => ({ openLinkedFileInEditor: vi.fn() }))

const wsl = {
  worktreeId: 'folder:proj',
  worktreePath: '/home/me/proj',
  runtimeEnvironmentId: 'wsl:ubuntu'
}
const source = { kind: 'runtime', runtimeEnvironmentId: 'wsl:ubuntu' } as const
const owner = 'runtime:wsl%3Aubuntu'
const local = { worktreeId: 'folder:local', worktreePath: '/project', runtimeEnvironmentId: null }
const openFilePath = vi.fn(async () => true)
const openInFileManager = vi.fn(async () => ({ ok: true }))
const download = vi.fn()
const initialState = useAppStore.getState()

beforeEach(() => {
  vi.stubGlobal('navigator', { userAgent: 'Windows NT 10.0' })
  vi.stubGlobal('window', {
    api: {
      shell: { openFilePath, openInFileManager },
      fs: { downloadFile: download, startDownloadedFile: download, saveDownloadedFile: download }
    }
  })
  registerWindowsPathAccessEnvironments(() => [
    {
      id: 'wsl:ubuntu',
      orcadDeployment: { kind: 'wsl', distro: 'Ubuntu', localPort: 7000, remotePort: 7001 }
    }
  ])
  useAppStore.setState({
    activeWorktreeId: wsl.worktreeId,
    activeWorkspaceExecutionHostId: owner,
    folderWorkspaces: [
      makeFolderWorkspace({ id: 'proj', folderPath: wsl.worktreePath, executionHostId: owner }),
      makeFolderWorkspace({ id: 'local', folderPath: local.worktreePath }),
      makeFolderWorkspace({ id: 'ssh', executionHostId: 'ssh:prod', connectionId: 'prod' })
    ]
  })
  vi.mocked(statUserOpenedPath).mockResolvedValue({ isDirectory: false, escapesWorktree: false })
  vi.mocked(statRemoteRuntimeFile).mockResolvedValue({ size: 42, isDirectory: false, mtime: 1 })
})

afterEach(() => {
  useAppStore.setState(initialState, true)
  registerWindowsPathAccessEnvironments(() => useAppStore.getState().runtimeEnvironments)
  vi.unstubAllGlobals()
  vi.clearAllMocks()
})

describe('terminal file ownership on a Windows desktop', () => {
  it('reveals the host-expanded home path only for the matching WSL owner', async () => {
    const context = getTerminalFileContext(
      wsl.worktreeId,
      wsl.worktreePath,
      wsl.runtimeEnvironmentId
    )
    expect(getTerminalFileSystemOpenOwnerHostId(context)).toBe(owner)
    vi.mocked(callHostRoute).mockResolvedValueOnce({
      worktree: wsl.worktreeId,
      absolutePath: '/home/me/proj/report.html',
      relativePath: 'report.html',
      exists: true,
      isDirectory: false
    })
    const path = '~/proj/report.html'
    const actions = buildFileLinkActions(path, null, null, wsl, source)
    await actions.secondaryActions?.find((row) => row.external)?.run()
    expect(openInFileManager).toHaveBeenCalledWith('/home/me/proj/report.html', owner)
    const mismatch = buildFileLinkActions(path, null, null, wsl, { kind: 'local' })
    expect(mismatch.secondaryActions?.find((row) => row.external)).toBeUndefined()
  })

  it('reveals a relative WSL OSC 8 link from the live cwd and falls back on ENOENT', async () => {
    const actions = buildFileLinkActions(
      '/home/me/proj/README.md',
      null,
      null,
      {
        ...wsl,
        relativeLinkPath: './README.md',
        relativeLinkCwd: '/home/me/proj',
        terminalHandle: 'term-1'
      },
      source
    )
    const reveal = actions.secondaryActions?.find((row) => row.external)
    vi.mocked(callHostRoute)
      .mockResolvedValueOnce({
        worktree: wsl.worktreeId,
        absolutePath: '/home/me/proj/sub/README.md',
        relativePath: 'sub/README.md',
        exists: true,
        isDirectory: false
      })
      .mockRejectedValueOnce(new Error('ENOENT'))

    await reveal?.run()
    await reveal?.run()
    expect(openInFileManager.mock.calls).toEqual([
      ['/home/me/proj/sub/README.md', owner],
      ['/home/me/proj/README.md', owner]
    ])
  })

  it('refuses Reveal if the distro stopped after the menu was built', async () => {
    const actions = buildFileLinkActions('~/report.html', null, null, wsl, source)
    useAppStore.setState({
      wslHostStatuses: {
        'wsl:ubuntu': {
          environmentId: 'wsl:ubuntu',
          distro: 'Ubuntu',
          state: 'distro-stopped',
          detail: null
        }
      }
    })
    await actions.secondaryActions?.find((row) => row.external)?.run()
    expect(callHostRoute).not.toHaveBeenCalled()
    expect(openInFileManager).not.toHaveBeenCalled()
    expect(toast.error).toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({ action: expect.any(Object) })
    )
  })

  it('reports a missing home path without sending the raw path to Explorer', async () => {
    const onOpenFailure = vi.fn()
    vi.mocked(callHostRoute).mockResolvedValueOnce({ relativePath: null, exists: false })
    const actions = buildFileLinkActions(
      '~/absent.txt',
      null,
      null,
      { ...wsl, onOpenFailure },
      source
    )
    await actions.secondaryActions?.find((row) => row.external)?.run()
    expect(onOpenFailure).toHaveBeenCalledWith(expect.objectContaining({ verdict: 'missing' }))
    expect(openInFileManager).not.toHaveBeenCalled()
  })

  it.each([
    [
      'remote server',
      'folder:server',
      'server',
      { kind: 'runtime', runtimeEnvironmentId: 'server' },
      'Windows',
      false
    ],
    ['SSH', 'folder:ssh', null, { kind: 'ssh', connectionId: 'prod' }, 'Windows', false],
    ['web client', wsl.worktreeId, 'wsl:ubuntu', source, 'Windows', true],
    ['Linux desktop', wsl.worktreeId, 'wsl:ubuntu', source, 'Linux', false]
  ] as const)(
    'keeps %s paths out of the desktop shell',
    (_, worktreeId, runtimeEnvironmentId, sourceOwner, userAgent, web) => {
      vi.stubGlobal('navigator', { userAgent })
      vi.stubGlobal('window', { __ORCA_WEB_CLIENT__: web })
      const deps = { ...wsl, worktreeId, runtimeEnvironmentId }
      const context = getTerminalFileContext(worktreeId, wsl.worktreePath, runtimeEnvironmentId)
      expect(getTerminalFileSystemOpenOwnerHostId(context)).toBeNull()
      const actions = buildFileLinkActions('/home/me/proj/a.txt', null, null, deps, sourceOwner)
      expect(actions.secondaryActions?.find((row) => row.external)).toBeUndefined()
      expect(actions.alternate?.label).toBe('Download & open with default app')
    }
  )
})

describe('terminal default app routing', () => {
  it('opens a granted WSL file in place only after the host verifies the grant', async () => {
    const path = '/tmp/report.html'
    vi.mocked(callHostRoute).mockResolvedValueOnce({
      worktree: wsl.worktreeId,
      absolutePath: path,
      relativePath: null,
      exists: true,
      isDirectory: false,
      openTarget: {
        kind: 'absolute-file',
        provider: 'local',
        absolutePath: path,
        grantId: 'grant-1',
        readOnly: true
      }
    })
    openDetectedFilePath(path, null, null, { ...wsl, openWithSystemDefault: true })
    await vi.waitFor(() => expect(openFilePath).toHaveBeenCalledWith(path, owner))
    expect(statRemoteRuntimeFile).toHaveBeenCalledWith(
      expect.objectContaining({ grantId: 'grant-1', absolutePath: path })
    )
    expect(download).not.toHaveBeenCalled()
  })

  it('reports a failed WSL HTML launch without downloading or opening it in Orca', async () => {
    openFilePath.mockResolvedValueOnce(false)
    openDetectedFilePath('/home/me/proj/report.html', null, null, {
      ...wsl,
      openWithSystemDefault: true
    })
    await vi.waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith("Failed to open 'report.html'.")
    )
    expect(openFilePath).toHaveBeenCalledWith('/home/me/proj/report.html', owner)
    expect(download).not.toHaveBeenCalled()
    expect(openTerminalHtmlFileInBrowser).not.toHaveBeenCalled()
    expect(openLinkedFileInEditor).not.toHaveBeenCalled()
  })

  it('previews WSL HTML through the host even on a Windows desktop', async () => {
    openDetectedFilePath('/home/me/proj/report.html', null, null, wsl)
    await vi.waitFor(() =>
      expect(openTerminalHtmlFileInBrowser).toHaveBeenCalledWith(
        expect.objectContaining({ canOpenWithSystemDefault: false, worktreeId: wsl.worktreeId })
      )
    )
    expect(openFilePath).not.toHaveBeenCalled()
  })

  it('falls back to the Orca browser when the local system browser cannot open HTML', async () => {
    openFilePath.mockResolvedValueOnce(false)
    openDetectedFilePath('/project/report.html', null, null, {
      ...local,
      browserDestination: 'system'
    })
    await vi.waitFor(() =>
      expect(openTerminalHtmlFileInBrowser).toHaveBeenCalledWith(
        expect.objectContaining({
          filePath: '/project/report.html',
          canOpenWithSystemDefault: true
        })
      )
    )
    expect(openFilePath).toHaveBeenCalledWith('/project/report.html', 'local', undefined)
  })

  it('falls back to the editor when the local default app cannot open a text file', async () => {
    openFilePath.mockResolvedValueOnce(false)
    openDetectedFilePath('/project/readme.md', null, null, {
      ...local,
      openWithSystemDefault: true
    })
    await vi.waitFor(() =>
      expect(openLinkedFileInEditor).toHaveBeenCalledWith(
        expect.objectContaining({ filePath: '/project/readme.md' }),
        null,
        { line: null, column: null },
        expect.any(Function)
      )
    )
    expect(openFilePath).toHaveBeenCalledWith('/project/readme.md', 'local', undefined)
  })

  it('reveals a WSL directory in Orca unless the system app was requested', async () => {
    const path = '/home/me/proj/docs'
    vi.mocked(statUserOpenedPath).mockResolvedValue({ isDirectory: true, escapesWorktree: false })
    openDetectedFilePath(path, null, null, wsl)
    await vi.waitFor(() =>
      expect(useAppStore.getState().pendingExplorerReveal).toMatchObject({
        worktreeId: wsl.worktreeId,
        filePath: path
      })
    )
    expect(openFilePath).not.toHaveBeenCalled()
    openDetectedFilePath(path, null, null, { ...wsl, openWithSystemDefault: true })
    await vi.waitFor(() => expect(openFilePath).toHaveBeenCalledWith(path, owner))
  })
})
