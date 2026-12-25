import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { registerWindowsPathAccessEnvironments } from '@/lib/files/os-open/windows-path-access'
import { useAppStore } from '@/store'
import type * as PathMapping from '../../host-files/terminal-file-path-mapping'

const {
  resolveHostWorkspaceFile,
  toastError,
  startWslHost,
  openFailure,
  worktreeRootLink,
  activateAndRevealWorktree
} = vi.hoisted(() => ({
  resolveHostWorkspaceFile: vi.fn(),
  worktreeRootLink: vi.fn((): { id: string; executionHostId: string } | null => null),
  activateAndRevealWorktree: vi.fn(),
  toastError: vi.fn(),
  startWslHost: vi.fn(async () => {}),
  openFailure: vi.fn()
}))
vi.mock('sonner', () => ({ toast: { error: toastError, info: vi.fn(), success: vi.fn() } }))
vi.mock('@/runtime/hosts/wsl/wsl-host-user-start', () => ({
  startWslHostAndReloadProjects: startWslHost
}))
vi.mock('../../host-files/terminal-host-workspace-file', () => ({
  CLIENT_LOCAL_FILE_TARGET: { kind: 'local' },
  hostGrantedEditorFields: vi.fn(),
  resolveHostWorkspaceFile
}))
// The terminal's workspace is on the WSL host; the store has no catalog to resolve it from.
vi.mock('../../host-files/terminal-file-path-mapping', async (importOriginal) => ({
  ...(await importOriginal<typeof PathMapping>()),
  getTerminalFileContext: (worktreeId: string, worktreePath: string) => ({
    target: { kind: 'environment', environmentId: 'wsl-g16' },
    worktreeId,
    worktreePath,
    sourceHostResolved: true
  })
}))
vi.mock('@/lib/workspace/activation/worktree-activation', () => ({
  activateAndRevealWorkspace: vi.fn(),
  activateAndRevealWorktree
}))
vi.mock('./terminal-worktree-path-link', () => ({
  resolveKnownWorktreeRootPathLink: worktreeRootLink,
  terminalFileSourceHost: () => null
}))

import { openDetectedFilePath } from './terminal-file-open-routing'

const WSL_HOST = {
  id: 'wsl-g16',
  orcadDeployment: {
    kind: 'wsl' as const,
    distro: 'orca-qa-g16',
    localPort: 7000,
    remotePort: 7001
  }
}
const STOPPED = {
  environmentId: 'wsl-g16',
  distro: 'orca-qa-g16',
  state: 'distro-stopped' as const,
  detail: null
}
const COULD_NOT_CONNECT = new Error('Could not connect to the runtime environment')
const openFilePath = vi.fn(async () => true)

function clickLink(
  gesture: { openWithSystemDefault?: boolean } = {},
  path = '/home/qa/outside/report.txt',
  reportsFailure = true
): void {
  openDetectedFilePath(path, null, null, {
    worktreeId: 'wt-1',
    worktreePath: '/home/qa/repo',
    runtimeEnvironmentId: 'wsl-g16',
    ...(reportsFailure ? { onOpenFailure: openFailure } : {}),
    ...gesture
  })
}

beforeEach(() => {
  vi.stubGlobal('navigator', { userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Orca' })
  vi.stubGlobal('window', { api: { shell: { openFilePath } } })
  registerWindowsPathAccessEnvironments(() => [WSL_HOST])
  resolveHostWorkspaceFile.mockRejectedValue(COULD_NOT_CONNECT)
})

afterEach(() => {
  useAppStore.setState({ wslHostStatuses: {} })
  vi.clearAllMocks()
  vi.unstubAllGlobals()
  registerWindowsPathAccessEnvironments(() => [])
})

describe('a terminal link to a stopped distro’s file', () => {
  it.each([
    ['Ctrl+click', {}],
    ['Ctrl+Shift+click', { openWithSystemDefault: true }]
  ])(
    '%s says the distro is stopped and offers Start, without asking the host',
    async (_, gesture) => {
      useAppStore.setState({ wslHostStatuses: { 'wsl-g16': STOPPED } })
      clickLink(gesture)
      await vi.waitFor(() => expect(toastError).toHaveBeenCalled())
      expect(toastError).toHaveBeenCalledWith("Failed to open 'report.txt'.", {
        description: 'orca-qa-g16 is stopped',
        action: expect.objectContaining({ label: 'Start' })
      })
      expect(resolveHostWorkspaceFile).not.toHaveBeenCalled()
      expect(openFailure).not.toHaveBeenCalled()
      expect(openFilePath).not.toHaveBeenCalled()
      // Start is the user's click; nothing boots the distro before it.
      expect(startWslHost).not.toHaveBeenCalled()
      toastError.mock.calls[0][1].action.onClick()
      expect(startWslHost).toHaveBeenCalledWith('wsl-g16')
    }
  )

  it('a distro that stops during the ask is said stopped too, not "couldn\'t check"', async () => {
    resolveHostWorkspaceFile.mockImplementation(async () => {
      useAppStore.setState({ wslHostStatuses: { 'wsl-g16': STOPPED } })
      throw COULD_NOT_CONNECT
    })
    clickLink()
    await vi.waitFor(() => expect(toastError).toHaveBeenCalled())
    expect(toastError.mock.calls[0][1]).toMatchObject({ description: 'orca-qa-g16 is stopped' })
    expect(openFailure).not.toHaveBeenCalled()
  })

  it('a distro that stops during folder resolution is refused before opening the folder', async () => {
    resolveHostWorkspaceFile.mockImplementationOnce(async () => {
      useAppStore.setState({ wslHostStatuses: { 'wsl-g16': STOPPED } })
      return {
        kind: 'host',
        absolutePath: '/home/qa/repo/dir',
        worktreeId: 'wt-1',
        worktreePath: '/home/qa/repo',
        executionHostId: 'runtime:wsl-g16',
        isDirectory: true
      }
    })
    clickLink({ openWithSystemDefault: true }, '/home/qa/repo/dir')
    await vi.waitFor(() => expect(toastError).toHaveBeenCalled())
    expect(toastError).toHaveBeenCalledWith("Failed to open 'dir'.", {
      description: 'orca-qa-g16 is stopped',
      action: expect.objectContaining({ label: 'Start' })
    })
    expect(openFilePath).not.toHaveBeenCalled()
    expect(openFailure).not.toHaveBeenCalled()
  })

  it('a running distro that cannot be reached still reports "couldn\'t check"', async () => {
    clickLink()
    await vi.waitFor(() => expect(openFailure).toHaveBeenCalled())
    expect(openFailure).toHaveBeenCalledWith({ verdict: 'unverifiable', error: COULD_NOT_CONNECT })
    expect(toastError).not.toHaveBeenCalled()
  })

  it('a bare dotted word (no failure reporting) stays silent, and still never asks the host', () => {
    useAppStore.setState({ wslHostStatuses: { 'wsl-g16': STOPPED } })
    clickLink({}, '/home/qa/repo/console.log', false)
    // The refusal runs before the first await, so the click has settled here.
    expect(toastError).not.toHaveBeenCalled()
    expect(resolveHostWorkspaceFile).not.toHaveBeenCalled()
  })

  it('a worktree-root link still switches workspace: that needs no host ask', async () => {
    useAppStore.setState({ wslHostStatuses: { 'wsl-g16': STOPPED } })
    worktreeRootLink.mockReturnValueOnce({ id: 'wt-2', executionHostId: 'runtime:wsl-g16' })
    clickLink({}, '/home/qa/other-repo')
    await vi.waitFor(() =>
      expect(activateAndRevealWorktree).toHaveBeenCalledWith('wt-2', {
        executionHostId: 'runtime:wsl-g16'
      })
    )
    expect(toastError).not.toHaveBeenCalled()
    expect(resolveHostWorkspaceFile).not.toHaveBeenCalled()
  })
})
