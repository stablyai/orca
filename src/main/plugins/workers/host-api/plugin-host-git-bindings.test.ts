import { describe, expect, it, vi } from 'vitest'
import {
  PLUGIN_GIT_HOST_HANDLERS,
  projectGitHistoryAnswer,
  projectGitRefsAnswer,
  projectGitStatusAnswer
} from './plugin-host-git-bindings'
import { PLUGIN_GIT_SUBJECT_MAX_LENGTH } from '../../../../shared/plugins/workers/plugin-host-api-git'
import { UNSCOPED_PLUGIN_HOST_CALL } from './plugin-host-call-scope'
import type { PluginHostMethodContext } from './plugin-host-method-bind'
import type { PluginHostServices } from './plugin-host-method-bindings'

// The one mapping between the runtime history page and the plugin answer: statistics must survive
// it, and a commit Git reports no diff for must stay null instead of a made-up zero.

it('carries each commit statistic and keeps a stat-less commit null', () => {
  const answer = projectGitHistoryAnswer({
    items: [
      {
        id: 'a'.repeat(40),
        parentIds: [],
        subject: 'with stats',
        author: 'A',
        timestamp: 1,
        statistics: { files: 3, insertions: 12, deletions: 4 },
        references: [{ name: 'main' }]
      },
      { id: 'b'.repeat(40), parentIds: [], subject: 'merge', references: [] }
    ],
    hasMore: false
  })

  expect(answer.commits.map(({ statistics }) => statistics)).toEqual([
    { files: 3, insertions: 12, deletions: 4 },
    null
  ])
  expect(answer.commits[0].refs).toEqual(['main'])
})

it('reports the checked-out branch as the short name the other calls return', () => {
  const answer = projectGitStatusAnswer({
    entries: [],
    head: 'a'.repeat(40),
    branch: 'refs/heads/feature/x',
    upstreamStatus: { hasUpstream: true, upstreamName: 'origin/feature/x', ahead: 2, behind: 1 }
  })

  expect(answer.branch).toBe('feature/x')
  expect(answer.upstream).toEqual({
    hasUpstream: true,
    upstreamName: 'origin/feature/x',
    ahead: 2,
    behind: 1
  })
})
/** The git.remotes binding plus the runtime call it makes, for one prepared call. */
function gitRemotes(answer?: unknown) {
  const runtimeRpc = vi.fn().mockResolvedValue(answer)
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the binding reads only the runtimeRpc service.
  const services = { runtimeRpc } as unknown as PluginHostServices
  const ctx: PluginHostMethodContext = {
    pluginId: 'plugin-1',
    surface: 'worker',
    services,
    scope: UNSCOPED_PLUGIN_HOST_CALL
  }
  const prepare = (params: Record<string, unknown>) =>
    PLUGIN_GIT_HOST_HANDLERS['git.remotes'].prepare(params)
  const run = async (params: Record<string, unknown>) => {
    const prepared = prepare(params)
    if (!prepared.ok) {
      throw new Error(prepared.issue)
    }
    return prepared.execute(ctx)
  }
  return { runtimeRpc, prepare, run }
}

describe('git.remotes', () => {
  it('TC-007-1 reads the workspace repository and returns every URL credential-free', async () => {
    const { runtimeRpc, run } = gitRemotes([
      { name: 'origin', url: 'https://user:secret@example.com/org/repo.git' },
      { name: 'upstream', url: 'git@github.com:org/repo.git' }
    ])

    const result = await run({ workspaceId: 'ws-1', repo: 'pkg/sub' })

    expect(result).toEqual({
      value: {
        remotes: [
          { name: 'origin', url: 'https://example.com/org/repo.git' },
          { name: 'upstream', url: 'git@github.com:org/repo.git' }
        ]
      }
    })
    expect(runtimeRpc).toHaveBeenCalledWith(
      'git.remotes',
      { worktree: 'id:ws-1', repoPath: 'pkg/sub' },
      {}
    )
  })

  it('TC-007-2 returns an empty list for a repository without remotes', async () => {
    const { run } = gitRemotes([])

    await expect(run({ workspaceId: 'ws-1', repo: '' })).resolves.toEqual({
      value: { remotes: [] }
    })
  })

  it('TC-007-3 refuses a repository path that leaves the workspace before the runtime call', async () => {
    const { runtimeRpc, run } = gitRemotes([])

    await expect(run({ workspaceId: 'ws-1', repo: '../outside' })).rejects.toMatchObject({
      code: 'invalid_params'
    })
    expect(runtimeRpc).not.toHaveBeenCalled()
  })
})

it('TC-011-2 git.refs keeps the host checkout path out of the plugin answer', () => {
  const answer = projectGitRefsAnswer([
    {
      id: 'refs/heads/main',
      name: 'main',
      revision: 'a'.repeat(40),
      category: 'branches',
      worktreePath: '/Users/dev/app'
    },
    { id: 'refs/heads/feat', name: 'feat', revision: 'b'.repeat(40), category: 'branches' }
  ])

  expect(answer.refs[0]).toMatchObject({ name: 'main', worktree: true })
  expect(answer.refs[1]).toMatchObject({ name: 'feat', worktree: false })
  expect(JSON.stringify(answer)).not.toContain('/Users/dev/app')
})

it('TC-013-2 an over-long subject is cut before the answer leaves the host', () => {
  const long = 's'.repeat(PLUGIN_GIT_SUBJECT_MAX_LENGTH + 50)
  const answer = projectGitHistoryAnswer({
    items: [{ id: 'a'.repeat(40), parentIds: [], subject: long, references: [] }],
    hasMore: false
  })

  expect(answer.commits[0].subject).toHaveLength(PLUGIN_GIT_SUBJECT_MAX_LENGTH)
})
