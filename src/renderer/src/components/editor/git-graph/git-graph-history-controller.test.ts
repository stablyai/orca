import { describe, expect, it, vi } from 'vitest'

const getRuntimeGitHistory = vi.hoisted(() => vi.fn())

vi.mock('@/runtime/source-control/git/runtime-git-status-client', () => ({
  getRuntimeGitHistory
}))
vi.mock('@/store', () => ({
  useAppStore: {
    getState: () => ({
      openFiles: [],
      gitGraphFiltersByWorktree: {},
      repos: [],
      worktreesByRepo: {}
    })
  }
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
