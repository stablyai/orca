import { beforeEach, describe, expect, it, vi } from 'vitest'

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
  useAppStore: { getState: () => storeState.value }
}))
vi.mock('@/lib/source-control/graph/git-graph-tab', () => ({
  gitGraphScope: () => ({
    worktree: { path: '/repo' },
    route: { executionHostId: 'local' },
    connectionId: null,
    target: { kind: 'local' }
  }),
  gitGraphScopeInputs: () => ({})
}))

const { GitGraphHistoryController } = await import('./git-graph-history-controller')

beforeEach(() => {
  getRuntimeGitHistory.mockReset()
  storeState.value = { openFiles: [], gitGraphFiltersByWorktree: {} }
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
    const controller = new GitGraphHistoryController('repo-1::/repo', 'all')

    await controller.refresh()

    expect(getRuntimeGitHistory).toHaveBeenCalledOnce()
    expect(getRuntimeGitHistory.mock.calls[0]?.[1]).toMatchObject({ refs: 'all' })
  })
})
