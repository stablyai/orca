import { describe, expect, it, vi } from 'vitest'
import { FLOATING_TERMINAL_WORKTREE_ID } from '../../../../shared/workspace/identity/floating-workspace-id'
import { resolveInitialAgentSessionLaunchDirectory } from './structured-agent-session-attach-preparation'

describe('resolveInitialAgentSessionLaunchDirectory', () => {
  it('prefers an explicit hostLaunchDirectory over project agentCwd', async () => {
    const resolveProjectAgentLaunchDirectory = vi.fn(async () => '/task/repo-a')
    await expect(
      resolveInitialAgentSessionLaunchDirectory(
        { resolveProjectAgentLaunchDirectory },
        'repo::/task/repo-b',
        '/pinned/fork'
      )
    ).resolves.toBe('/pinned/fork')
    expect(resolveProjectAgentLaunchDirectory).not.toHaveBeenCalled()
  })

  it('resolves project agentCwd for non-floating workspaces', async () => {
    const resolveProjectAgentLaunchDirectory = vi.fn(async () => '/task/repo-a')
    await expect(
      resolveInitialAgentSessionLaunchDirectory(
        { resolveProjectAgentLaunchDirectory },
        'repo::/task/repo-b'
      )
    ).resolves.toBe('/task/repo-a')
    expect(resolveProjectAgentLaunchDirectory).toHaveBeenCalledWith('repo::/task/repo-b')
  })

  it('keeps floating workspaces pinned via resolveWorkspacePath', async () => {
    const resolveWorkspacePath = vi.fn(async () => '/floating')
    const resolveProjectAgentLaunchDirectory = vi.fn(async () => '/task/repo-a')
    await expect(
      resolveInitialAgentSessionLaunchDirectory(
        { resolveWorkspacePath, resolveProjectAgentLaunchDirectory },
        FLOATING_TERMINAL_WORKTREE_ID
      )
    ).resolves.toBe('/floating')
    expect(resolveProjectAgentLaunchDirectory).not.toHaveBeenCalled()
  })

  it('throws when a floating workspace path is unavailable', async () => {
    await expect(
      resolveInitialAgentSessionLaunchDirectory(
        { resolveWorkspacePath: async () => '' },
        FLOATING_TERMINAL_WORKTREE_ID
      )
    ).rejects.toThrow('floating_agent_session_launch_directory_unavailable')
  })
})
