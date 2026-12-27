import { describe, expect, it } from 'vitest'
import type { RuntimeGitTarget } from './runtime-git-command-target'
import { RuntimeJjCommands } from './runtime-jj-commands'

function wslCommands(path: string, wslDistro?: string): RuntimeJjCommands {
  const info = { path, head: '', branch: 'main', isBare: false, isMainWorktree: true }
  const worktree: RuntimeGitTarget['worktree'] = {
    ...info,
    git: info,
    id: 'wt-1',
    repoId: 'repo-1',
    displayName: 'repo',
    comment: '',
    linkedIssue: null,
    linkedPR: null,
    linkedLinearIssue: null,
    isArchived: false,
    isUnread: false,
    isPinned: false,
    sortOrder: 0,
    lastActivityAt: 0
  }
  return new RuntimeJjCommands({
    resolveRuntimeGitTarget: async () => ({
      worktree,
      executionHostId: 'local',
      ...(wslDistro ? { localGitOptions: { wslDistro } } : {})
    }),
    getRuntimeSettings: () => ({}),
    getJjSettings: () => ({ experimentalJujutsu: true })
  })
}

describe('RuntimeJjCommands on WSL checkouts', () => {
  // The paths do not exist: inspecting them would report a failed probe, not an unsupported host.
  it.each([
    ['a registered WSL distro', '/home/dev/missing-repo', 'Ubuntu'],
    ['a WSL UNC path', '\\\\wsl.localhost\\Ubuntu\\home\\dev\\missing-repo', undefined]
  ])('answers unsupported-host for %s without inspecting the checkout', async (_, path, distro) => {
    const commands = wslCommands(path, distro)
    const unsupported = { kind: 'unverified', reason: 'unsupported-host' }

    await expect(commands.getRuntimeJjWorkspaceState('id:wt-1')).resolves.toEqual(unsupported)
    await expect(commands.refreshRuntimeJjWorkspace('id:wt-1')).resolves.toEqual(unsupported)
  })
})
