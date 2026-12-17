import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const getRuntimeGitHistory = vi.hoisted(() => vi.fn())
const storeState = vi.hoisted(() => {
  const value: {
    openFiles: unknown[]
    gitGraphFiltersByWorktree: Record<string, string>
  } = {
    openFiles: [],
    gitGraphFiltersByWorktree: {}
  }
  return { value }
})

vi.mock('@/runtime/source-control/git/runtime-git-status-client', () => ({
  getRuntimeGitHistory
}))
vi.mock('@/store', () => ({
  useAppStore: { getState: () => storeState.value, subscribe: vi.fn(() => () => {}) }
}))
vi.mock('@/lib/source-control/graph/git-graph-tab', () => ({
  gitGraphScope: (_worktreeId: string, _state: unknown, executionHostId?: string) => ({
    worktree: { path: '/repo' },
    route: { executionHostId: executionHostId ?? 'local' },
    connectionId: null,
    target: { kind: 'local' }
  }),
  gitGraphScopeInputs: () => ({})
}))

const { GitGraphHistoryController } = await import('./git-graph-history-controller')

beforeEach(() => {
  getRuntimeGitHistory.mockReset()
  storeState.value = { openFiles: [], gitGraphFiltersByWorktree: {} }
  vi.stubGlobal('window', { addEventListener: vi.fn(), removeEventListener: vi.fn() })
})

afterEach(() => {
  vi.unstubAllGlobals()
})

async function historyErrorFor(rejection: Error): Promise<string | undefined> {
  getRuntimeGitHistory.mockRejectedValueOnce(rejection)
  const controller = new GitGraphHistoryController('repo-1::/repo')
  await controller.refresh()
  return controller.view.getState().error
}

describe('GitGraphHistoryController load errors', () => {
  it("shows git's reason line instead of Electron's IPC wrapper", async () => {
    await expect(
      historyErrorFor(
        new Error(
          "Error invoking remote method 'git:history': Error: Command failed: git log --format=%H HEAD\nfatal: your current branch 'main' does not have any commits yet"
        )
      )
    ).resolves.toBe("fatal: your current branch 'main' does not have any commits yet")
    await expect(
      historyErrorFor(
        new Error(
          "Error invoking remote method 'git:history': WslDistroStoppedError: WSL distro 'Ubuntu' is not running."
        )
      )
    ).resolves.toBe("WSL distro 'Ubuntu' is not running.")
  })
})

describe('GitGraphHistoryController embedded refs', () => {
  it('keeps the embedded graph on all refs instead of the saved graph filter', async () => {
    storeState.value.gitGraphFiltersByWorktree = { 'repo-1::/repo': 'head' }
    getRuntimeGitHistory.mockResolvedValueOnce({
      items: [],
      hasIncomingChanges: false,
      hasOutgoingChanges: false,
      hasMore: false,
      limit: 50
    })
    const controller = new GitGraphHistoryController('repo-1::/repo', { refs: 'all' })

    await controller.refresh()

    expect(getRuntimeGitHistory).toHaveBeenCalledOnce()
    expect(getRuntimeGitHistory.mock.calls[0]?.[1]).toMatchObject({ refs: 'all' })
  })

  it('pins embedded history to the panel execution host', () => {
    storeState.value.openFiles = [
      {
        id: 'repo-1::/repo::git-graph',
        operationProvenance: { generation: { route: { executionHostId: 'ssh:host-a' } } }
      }
    ]
    const controller = new GitGraphHistoryController('repo-1::/repo', {
      refs: 'all',
      executionHostId: 'ssh:host-b'
    })

    expect(controller.executionHostId).toBe('ssh:host-b')
    expect(controller.scope?.route.executionHostId).toBe('ssh:host-b')
  })

  it('does not wake WSL on passive attach, but manual refresh can wake it', async () => {
    getRuntimeGitHistory.mockResolvedValue({
      items: [],
      hasIncomingChanges: false,
      hasOutgoingChanges: false,
      hasMore: false,
      limit: 50
    })
    const controller = new GitGraphHistoryController('repo-1::/repo', {
      refs: 'all',
      wakeWslDistroOnAttach: false
    })
    const detach = controller.attach()

    await controller.settledResult()
    expect(getRuntimeGitHistory.mock.calls[0]?.[1]).toMatchObject({ wakeWslDistro: false })

    await controller.refresh()
    expect(getRuntimeGitHistory.mock.calls[1]?.[1]).toMatchObject({ wakeWslDistro: true })
    await controller.refresh(false)
    expect(getRuntimeGitHistory.mock.calls[2]?.[1]).toMatchObject({ wakeWslDistro: false })

    detach()
    controller.dispose()
  })
})
