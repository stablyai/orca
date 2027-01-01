import { describe, expect, it, vi } from 'vitest'
import { formatWorktreePs } from './worktree-ps-format'
import { selectWorktreeCreateCwdContext } from '../workspace-selection/caller-host-worktree-selection'
import { assertGitLabLinkFlagProjectsMatch } from './worktree-gitlab-link-context'
import {
  RepoBaseRefDefault,
  RepoHooksCheck,
  RepoSearchRefs,
  RepoSetBaseRef,
  RepoUpdate
} from '../../shared/rpc-contract/projects/repo-params'
import type { RuntimeClient } from '../runtime/client'
import type { RuntimeWorktreePsResult } from '../../shared/worktree/catalog/runtime-worktree-contracts'

describe('twin-host CLI repo/worktree selectors and repo-* RPC params', () => {
  it('qualifies twin worktreeIds with --host and keeps lineage names separate in worktree ps', () => {
    const base = {
      branch: 'main',
      repo: 'acme/app',
      repoId: 'repo-1',
      path: '/work/app',
      agents: [],
      terminalCount: 0,
      hasLivePty: false,
      unread: false
    }
    const result = {
      hostScope: { hostIds: ['local', 'ssh:box-b'], omittedHostIds: [] },
      totalCount: 4,
      truncated: false,
      worktrees: [
        {
          ...base,
          worktreeId: 'wt-parent',
          hostId: 'local',
          displayName: 'Local Parent',
          childWorktreeIds: ['wt-child']
        },
        {
          ...base,
          worktreeId: 'wt-child',
          hostId: 'local',
          displayName: 'Local Child',
          parentWorktreeId: 'wt-parent'
        },
        {
          ...base,
          worktreeId: 'wt-parent',
          hostId: 'ssh:box-b',
          displayName: 'Remote Parent',
          childWorktreeIds: ['wt-child']
        },
        {
          ...base,
          worktreeId: 'wt-child',
          hostId: 'ssh:box-b',
          displayName: 'Remote Child',
          parentWorktreeId: 'wt-parent'
        }
      ]
    } as unknown as Parameters<typeof formatWorktreePs>[0]

    const formatted = formatWorktreePs(result, Date.now())
    expect(formatted).toContain('--worktree id:wt-parent --host local')
    expect(formatted).toContain('--worktree id:wt-parent --host ssh:box-b')
    expect(formatted).toContain('--worktree id:wt-child --host local')
    expect(formatted).toContain('--worktree id:wt-child --host ssh:box-b')
    expect(formatted).toContain('under Local Parent')
    expect(formatted).toContain('started 1 workspace: Local Child')
    expect(formatted).toContain('under Remote Parent')
    expect(formatted).toContain('started 1 workspace: Remote Child')
  })

  it('preserves repoHostId when inferring enclosing repo from cwd', () => {
    const prevWt = process.env.ORCA_WORKTREE_ID
    delete process.env.ORCA_WORKTREE_ID
    try {
      const catalog = [
        {
          id: 'wt-1',
          repoId: 'repo-twin',
          repo: 'acme/app',
          hostId: 'local',
          path: '/work/app',
          branch: 'main'
        },
        {
          id: 'wt-1',
          repoId: 'repo-twin',
          repo: 'acme/app',
          hostId: 'ssh:box-b',
          path: '/work/app',
          branch: 'main'
        }
      ] as unknown as Parameters<typeof selectWorktreeCreateCwdContext>[0]

      const context = selectWorktreeCreateCwdContext(catalog, '/work/app/src', true, false)
      expect(context.repoId).toBe('repo-twin')
      expect(context.repoHostId).toBe('local')
    } finally {
      if (prevWt === undefined) {
        delete process.env.ORCA_WORKTREE_ID
      } else {
        process.env.ORCA_WORKTREE_ID = prevWt
      }
    }
  })

  it('forwards worktree.hostId as repoHostId when checking GitLab link flags', async () => {
    const call = vi.fn(async (method: string) => {
      if (method === 'worktree.show') {
        return {
          result: {
            worktree: {
              repoId: 'repo-twin',
              hostId: 'ssh:box-b',
              linkedTaskSourceContext: null
            }
          }
        }
      }
      return {
        result: {
          repo: {
            gitRemoteIdentity: { remoteUrl: 'https://gitlab.example.com/group/app.git' }
          }
        }
      }
    })
    const flags = new Map<string, string | boolean>([
      ['gitlab-issue', 'https://gitlab.example.com/group/app/-/issues/42']
    ])

    await assertGitLabLinkFlagProjectsMatch(flags, { call } as unknown as RuntimeClient, {
      worktree: 'id:wt-1'
    })

    expect(call).toHaveBeenNthCalledWith(2, 'repo.show', {
      repo: 'id:repo-twin',
      repoHostId: 'ssh:box-b'
    })
  })

  it('keeps repoHostId on repo.* RPC param schemas', () => {
    expect(RepoSetBaseRef.parse({ repo: 'id:r1', ref: 'main', repoHostId: 'ssh:b' })).toMatchObject(
      { repo: 'id:r1', ref: 'main', repoHostId: 'ssh:b' }
    )
    expect(
      RepoUpdate.parse({ repo: 'id:r1', repoHostId: 'ssh:b', updates: { upstream: null } })
    ).toMatchObject({ repo: 'id:r1', repoHostId: 'ssh:b' })
    expect(
      RepoSearchRefs.parse({ repo: 'id:r1', query: 'main', repoHostId: 'ssh:b' })
    ).toMatchObject({ repo: 'id:r1', query: 'main', repoHostId: 'ssh:b' })
    expect(RepoBaseRefDefault.parse({ repo: 'id:r1', repoHostId: 'ssh:b' })).toMatchObject({
      repo: 'id:r1',
      repoHostId: 'ssh:b'
    })
    expect(RepoHooksCheck.parse({ repo: 'id:r1', repoHostId: 'ssh:b' })).toMatchObject({
      repo: 'id:r1',
      repoHostId: 'ssh:b'
    })
    void (null as unknown as RuntimeWorktreePsResult)
  })
})
