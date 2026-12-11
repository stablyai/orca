import { describe, expect, it, vi } from 'vitest'
import {
  PLUGIN_GIT_HOST_HANDLERS,
  projectGitHistoryAnswer,
  projectGitRefsAnswer,
  projectGitStatusAnswer
} from './plugin-host-git-bindings'
import { PLUGIN_GIT_SUBJECT_MAX_LENGTH } from '../../../../shared/plugins/workers/plugin-host-api-git'
import { PLUGIN_HOST_API } from '../../../../shared/plugins/workers/plugin-host-api'
import { PluginHostCallError, UNSCOPED_PLUGIN_HOST_CALL } from './plugin-host-call-scope'
import { BranchSwitchRefusedError } from '../../../git/worktrees/checkout/branch-switch'
import { BranchSwitchCollisionError } from '../../../git/worktrees/checkout/branch-switch-target'
import type { PluginRuntimeRpc } from './plugin-host-runtime-call'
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

it('TC-006 marks exactly the entries Git reports as conflicted', () => {
  const answer = projectGitStatusAnswer({
    entries: [
      { path: 'a.txt', status: 'modified', area: 'unstaged', conflictKind: 'both_modified' },
      { path: 'b.txt', status: 'modified', area: 'unstaged' }
    ]
  })

  expect(answer.entries.map(({ conflicted }) => conflicted)).toEqual([true, false])
})

/** The git.status binding plus the runtime call it makes, for one prepared call. */
function gitStatus(entries: Record<string, unknown>[]) {
  const runtimeRpc = vi.fn().mockResolvedValue({ entries })
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the binding reads only the runtimeRpc service.
  const services = { runtimeRpc } as unknown as PluginHostServices
  const ctx: PluginHostMethodContext = {
    pluginId: 'plugin-1',
    surface: 'worker',
    services,
    scope: UNSCOPED_PLUGIN_HOST_CALL
  }
  const prepare = (params: Record<string, unknown>) =>
    PLUGIN_GIT_HOST_HANDLERS['git.status'].prepare(params)
  const run = async (params: Record<string, unknown>) => {
    const prepared = prepare(params)
    if (!prepared.ok) {
      throw new Error(prepared.issue)
    }
    return prepared.execute(ctx)
  }
  return { runtimeRpc, prepare, run }
}

describe('git.status conflicted flag', () => {
  it('TC-006 keeps the flag on the answer the plugin schema validates', async () => {
    const { run } = gitStatus([
      { path: 'a.txt', status: 'modified', area: 'unstaged', conflictKind: 'both_modified' },
      { path: 'b.txt', status: 'modified', area: 'unstaged' }
    ])

    const result = await run({ workspaceId: 'ws-1', repo: '' })

    expect(result).toMatchObject({
      value: { entries: [{ conflicted: true }, { conflicted: false }] }
    })
  })
})

/** The git.diff binding plus the runtime calls it makes, for one prepared call. */
function gitDiff(routes: Record<string, unknown>) {
  const runtimeRpc = vi.fn(async (method: string, _params?: unknown) => {
    if (!(method in routes)) {
      throw new Error(`unexpected runtime method ${method}`)
    }
    return routes[method]
  })
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the binding reads only the runtimeRpc service.
  const services = { runtimeRpc } as unknown as PluginHostServices
  const ctx: PluginHostMethodContext = {
    pluginId: 'plugin-1',
    surface: 'worker',
    services,
    scope: UNSCOPED_PLUGIN_HOST_CALL
  }
  const run = async (params: Record<string, unknown>) => {
    const prepared = PLUGIN_GIT_HOST_HANDLERS['git.diff'].prepare(params)
    if (!prepared.ok) {
      throw new Error(prepared.issue)
    }
    return prepared.execute(ctx)
  }
  const callOf = (method: string) =>
    runtimeRpc.mock.calls.filter(([called]) => called === method).map(([, params]) => params)
  return { runtimeRpc, run, callOf }
}

describe('git.commitFiles', () => {
  const runCommitFiles = (answer: unknown) => {
    const runtimeRpc = vi.fn(async () => answer)
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the binding reads only the runtimeRpc service.
    const services = { runtimeRpc } as unknown as PluginHostServices
    const ctx: PluginHostMethodContext = {
      pluginId: 'plugin-1',
      surface: 'worker',
      services,
      scope: UNSCOPED_PLUGIN_HOST_CALL
    }
    const prepared = PLUGIN_GIT_HOST_HANDLERS['git.commitFiles'].prepare({
      workspaceId: 'ws-1',
      repo: '',
      sha: 'a'.repeat(40)
    })
    if (!prepared.ok) {
      throw new Error(prepared.issue)
    }
    return prepared.execute(ctx)
  }

  it('TC-021-1 refuses a sha the repository does not have', async () => {
    await expect(
      runCommitFiles({
        summary: { commitOid: 'a'.repeat(40), parentOid: null, status: 'invalid-commit' },
        entries: []
      })
    ).rejects.toMatchObject({ code: 'action_failed' })
  })

  it('TC-021-2 refuses an unreadable change list instead of reporting an empty one', async () => {
    await expect(
      runCommitFiles({
        summary: { commitOid: 'a'.repeat(40), parentOid: null, status: 'error' },
        entries: []
      })
    ).rejects.toMatchObject({ code: 'action_failed' })
  })

  it('TC-021-3 keeps a ready comparison with no entries', async () => {
    const answer = {
      summary: { commitOid: 'a'.repeat(40), parentOid: null, status: 'ready' },
      entries: []
    }
    await expect(runCommitFiles(answer)).resolves.toEqual({ value: { entries: [] } })
  })
})

describe('git.diff', () => {
  const diffAnswer = { kind: 'text', originalContent: 'old', modifiedContent: 'new' }

  it('resolves the commit parent before reading a commit diff', async () => {
    const { run, callOf } = gitDiff({
      'git.commitCompare': {
        summary: { commitOid: 'c'.repeat(40), parentOid: 'p'.repeat(40), status: 'ready' },
        entries: [{ path: 'src/a.ts', status: 'M' }]
      },
      'git.commitDiff': diffAnswer
    })

    await expect(
      run({ workspaceId: 'ws-1', repo: '', target: 'c'.repeat(40), path: 'src/a.ts' })
    ).resolves.toEqual({
      value: { kind: 'text', originalContent: 'old', modifiedContent: 'new', path: 'src/a.ts' }
    })
    expect(callOf('git.commitDiff')).toEqual([
      {
        worktree: 'id:ws-1',
        commitOid: 'c'.repeat(40),
        filePath: 'src/a.ts',
        parentOid: 'p'.repeat(40)
      }
    ])
  })

  it('passes the rename source from the commit comparison', async () => {
    const { run, callOf } = gitDiff({
      'git.commitCompare': {
        summary: { commitOid: 'c'.repeat(40), parentOid: 'p'.repeat(40), status: 'ready' },
        entries: [{ path: 'src/new.ts', status: 'R', oldPath: 'src/old.ts' }]
      },
      'git.commitDiff': diffAnswer
    })

    await run({ workspaceId: 'ws-1', repo: '', target: 'c'.repeat(40), path: 'src/new.ts' })

    expect(callOf('git.commitDiff')[0]).toMatchObject({ oldPath: 'src/old.ts' })
  })

  it('keeps a root commit parentless instead of inventing one', async () => {
    const { run, callOf } = gitDiff({
      'git.commitCompare': {
        summary: { commitOid: 'c'.repeat(40), parentOid: null, status: 'ready' },
        entries: [{ path: 'src/a.ts', status: 'A' }]
      },
      'git.commitDiff': diffAnswer
    })

    await run({ workspaceId: 'ws-1', repo: '', target: 'c'.repeat(40), path: 'src/a.ts' })

    expect(callOf('git.commitDiff')[0]).toMatchObject({ parentOid: null })
    expect(callOf('git.commitDiff')[0]).not.toHaveProperty('oldPath')
  })

  it('refuses a target that is not a commit and never reads a diff', async () => {
    const { run, callOf } = gitDiff({
      'git.commitCompare': {
        summary: { commitOid: 'c'.repeat(40), parentOid: null, status: 'invalid-commit' },
        entries: []
      }
    })

    await expect(
      run({ workspaceId: 'ws-1', repo: '', target: 'c'.repeat(40), path: 'src/a.ts' })
    ).rejects.toMatchObject({ code: 'invalid_params' })
    expect(callOf('git.commitDiff')).toEqual([])
  })

  it('forwards the caller-supplied oldPath for a staged rename WIP diff', async () => {
    const { run, callOf } = gitDiff({ 'git.diff': diffAnswer })

    await run({
      workspaceId: 'ws-1',
      repo: '',
      target: 'WIP',
      path: 'src/new.ts',
      staged: true,
      oldPath: 'src/old.ts'
    })

    expect(callOf('git.diff')).toEqual([
      {
        worktree: 'id:ws-1',
        filePath: 'src/new.ts',
        staged: true,
        compareAgainstHead: true,
        oldPath: 'src/old.ts'
      }
    ])
  })
})

it('TC-013-3 an over-long author is cut before the answer leaves the host', () => {
  const long = 'a'.repeat(600)
  const answer = projectGitHistoryAnswer({
    items: [{ id: 'a'.repeat(40), parentIds: [], subject: 's', author: long, references: [] }],
    hasMore: false
  })

  expect(answer.commits[0].author).toHaveLength(512)
})

it('TC-013-4 a crowded commit keeps every decoration instead of failing the page', () => {
  const refs = Array.from({ length: 300 }, (_, index) => ({ name: `tag-${index}` }))
  const answer = projectGitHistoryAnswer({
    items: [{ id: 'a'.repeat(40), parentIds: [], subject: 's', references: refs }],
    hasMore: false
  })

  expect(answer.commits[0].refs).toHaveLength(300)
})

describe('git.history anchoring', () => {
  const runHistory = async (params: Record<string, unknown>) => {
    const runtimeRpc = vi.fn(async (_method: string, _params?: unknown) => ({
      items: [],
      hasMore: false
    }))
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the binding reads only the runtimeRpc service.
    const services = { runtimeRpc } as unknown as PluginHostServices
    const prepared = PLUGIN_GIT_HOST_HANDLERS['git.history'].prepare(params)
    if (!prepared.ok) {
      throw new Error(prepared.issue)
    }
    await prepared.execute({
      pluginId: 'plugin-1',
      surface: 'worker',
      services,
      scope: UNSCOPED_PLUGIN_HOST_CALL
    })
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the mock records the RPC params object.
    return runtimeRpc.mock.calls[0][1] as Record<string, unknown>
  }

  it('walks the baseRef history instead of HEAD when no refs selector is given', async () => {
    const forwarded = await runHistory({
      workspaceId: 'ws-1',
      repo: '',
      limit: 20,
      baseRef: 'refs/heads/feature'
    })

    expect(forwarded.refs).toEqual(['refs/heads/feature'])
  })

  it('keeps an explicit refs selector over the baseRef anchor', async () => {
    const forwarded = await runHistory({
      workspaceId: 'ws-1',
      repo: '',
      limit: 20,
      baseRef: 'refs/heads/feature',
      refs: 'all'
    })

    expect(forwarded.refs).toBe('all')
  })
})

const startPoint = 'a'.repeat(40)

/** The write binding plus the runtime call it makes, for one prepared call. */
function gitWrite(
  name: 'git.fetch' | 'git.pull' | 'git.createBranch' | 'git.switchBranch',
  runtime: () => Promise<unknown>,
  scope: PluginHostMethodContext['scope'] = UNSCOPED_PLUGIN_HOST_CALL
) {
  const runtimeRpc = vi.fn<PluginRuntimeRpc>(runtime)
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the binding reads only the runtimeRpc service.
  const services = { runtimeRpc } as unknown as PluginHostServices
  const ctx: PluginHostMethodContext = {
    pluginId: 'plugin-1',
    surface: 'worker',
    services,
    scope
  }
  const prepare = (params: Record<string, unknown>) =>
    PLUGIN_GIT_HOST_HANDLERS[name].prepare(params)
  const run = async (params: Record<string, unknown>) => {
    const prepared = prepare(params)
    if (!prepared.ok) {
      throw new Error(prepared.issue)
    }
    return prepared.execute(ctx)
  }
  return { runtimeRpc, prepare, run }
}

describe('Git writes', () => {
  it('TC-008-1 fetches the root repository as an effect of the calling plugin', async () => {
    const { runtimeRpc, run } = gitWrite('git.fetch', async () => ({ ok: true }))

    await expect(run({ workspaceId: 'ws-1' })).resolves.toEqual({ value: { ok: true } })
    expect(runtimeRpc).toHaveBeenCalledWith(
      'git.fetch',
      { worktree: 'id:ws-1' },
      expect.objectContaining({ plugin: { key: 'plugin-1', name: 'plugin-1' } })
    )
    const options = runtimeRpc.mock.calls[0]?.[2]
    expect(options?.plugin).toEqual({ key: 'plugin-1', name: 'plugin-1' })
    expect(options?.beforeEffect).toBeTypeOf('function')
    expect(() => options?.beforeEffect?.()).not.toThrow()
  })

  it('TC-008-1 pulls the root repository and answers ok', async () => {
    const { runtimeRpc, run } = gitWrite('git.pull', async () => ({ ok: true }))

    await expect(run({ workspaceId: 'ws-1' })).resolves.toEqual({ value: { ok: true } })
    expect(runtimeRpc).toHaveBeenCalledWith('git.pull', { worktree: 'id:ws-1' }, expect.anything())
  })

  it('TC-008-1 creates the branch at the full commit id without switching', async () => {
    const { runtimeRpc, run } = gitWrite('git.createBranch', async () => ({
      outcome: 'landed',
      branch: 'feature/x'
    }))

    await expect(run({ workspaceId: 'ws-1', name: 'feature/x', startPoint })).resolves.toEqual({
      value: { ok: true, branch: 'feature/x' }
    })
    expect(runtimeRpc).toHaveBeenCalledWith(
      'git.createBranch',
      { worktree: 'id:ws-1', name: 'feature/x', startPoint },
      expect.anything()
    )
  })

  it('TC-008-2 refuses a branch creation the runtime did not land', async () => {
    const { run } = gitWrite('git.createBranch', async () => ({
      outcome: 'refused',
      message: 'A branch named feature/x already exists'
    }))

    await expect(run({ workspaceId: 'ws-1', name: 'feature/x', startPoint })).rejects.toMatchObject(
      {
        code: 'action_failed',
        message: 'A branch named feature/x already exists'
      }
    )
  })

  it('TC-008-1 switches to the local branch the call names', async () => {
    const { runtimeRpc, run } = gitWrite('git.switchBranch', async () => ({
      ok: true,
      branch: 'feature/x'
    }))

    await expect(run({ workspaceId: 'ws-1', name: 'feature/x' })).resolves.toEqual({
      value: { ok: true, branch: 'feature/x' }
    })
    expect(runtimeRpc).toHaveBeenCalledWith(
      'git.switchBranch',
      { worktree: 'id:ws-1', target: { kind: 'local', name: 'feature/x' } },
      expect.anything()
    )
  })

  it('TC-008-3 keeps the reason a branch switch was refused', async () => {
    const refusal = new BranchSwitchRefusedError(
      'Commit or stash the changes before switching branches.'
    )
    const { run } = gitWrite('git.switchBranch', async () => {
      throw refusal
    })

    await expect(run({ workspaceId: 'ws-1', name: 'feature/x' })).rejects.toMatchObject({
      code: 'action_failed',
      message: refusal.message
    })
  })

  it('TC-008-3 keeps the reason a branch name collided, even wrapped by the runtime', async () => {
    const collision = new BranchSwitchCollisionError('feature/x')
    // The in-process runtime answers a refusal with its code and keeps the thrown error as `cause`.
    const { run } = gitWrite('git.switchBranch', async () => {
      throw new Error(collision.message, { cause: collision })
    })

    await expect(run({ workspaceId: 'ws-1', name: 'feature/x' })).rejects.toMatchObject({
      code: 'action_failed',
      message: collision.message
    })
  })

  it('TC-008-3 replaces any other runtime failure with the fixed wording', async () => {
    const { run } = gitWrite('git.fetch', async () => {
      throw new Error('dial tcp 10.0.0.1:443: connect: refused')
    })

    await expect(run({ workspaceId: 'ws-1' })).rejects.toMatchObject({
      code: 'action_failed',
      message: 'Orca could not complete this action'
    })
  })

  it('TC-008-3 refuses a write once the plugin lost its approval, before running anything', async () => {
    const { runtimeRpc, run } = gitWrite('git.fetch', async () => ({ ok: true }), {
      assertActive: () => {
        throw new PluginHostCallError('consent_required', 'plugin is no longer enabled')
      }
    })

    await expect(run({ workspaceId: 'ws-1' })).rejects.toMatchObject({ code: 'consent_required' })
    expect(runtimeRpc).not.toHaveBeenCalled()
  })
})

type GitFileWriteName = 'git.stage' | 'git.unstage' | 'git.discard'

/** The file-write binding plus the runtime call it makes, for one prepared call. */
function gitFileWrite(name: GitFileWriteName, services?: PluginHostServices) {
  const runtimeRpc = vi.fn<PluginRuntimeRpc>(async () => ({ ok: true }))
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the binding reads only the runtimeRpc service (or none, to test the refusal).
  const hostServices = services ?? ({ runtimeRpc } as unknown as PluginHostServices)
  const ctx: PluginHostMethodContext = {
    pluginId: 'plugin-1',
    surface: 'worker',
    services: hostServices,
    scope: UNSCOPED_PLUGIN_HOST_CALL
  }
  const run = async (params: Record<string, unknown>) => {
    const prepared = PLUGIN_GIT_HOST_HANDLERS[name].prepare(params)
    if (!prepared.ok) {
      throw new Error(prepared.issue)
    }
    return prepared.execute(ctx)
  }
  return { runtimeRpc, run }
}

describe('Git file writes', () => {
  const routes = [
    ['git.stage', 'git.bulkStage'],
    ['git.unstage', 'git.bulkUnstage'],
    ['git.discard', 'git.bulkDiscard']
  ] as const

  it.each(routes)('TC-008-1 routes %s to %s with the repository named', async (name, method) => {
    const { runtimeRpc, run } = gitFileWrite(name)

    await expect(
      run({ workspaceId: 'ws-1', repo: 'pkg/sub', paths: ['a.ts', 'b.txt'] })
    ).resolves.toEqual({ value: { ok: true } })
    expect(runtimeRpc).toHaveBeenCalledWith(
      method,
      { worktree: 'id:ws-1', repoPath: 'pkg/sub', filePaths: ['a.ts', 'b.txt'] },
      expect.objectContaining({ plugin: { key: 'plugin-1', name: 'plugin-1' } })
    )
  })

  it.each(routes)('TC-008-2 omits repoPath when %s names the workspace root', async (name, method) => {
    const { runtimeRpc, run } = gitFileWrite(name)

    await expect(run({ workspaceId: 'ws-1', repo: '', paths: ['a.ts'] })).resolves.toEqual({
      value: { ok: true }
    })
    // The method too: a root write that routes to another bulk call would pass a params-only check.
    expect(runtimeRpc).toHaveBeenCalledWith(
      method,
      { worktree: 'id:ws-1', filePaths: ['a.ts'] },
      expect.anything()
    )
  })

  it.each(routes)('TC-008-3 answers unavailable when this host cannot run %s', async (name) => {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: an empty service set is what a host without a runtime hands a binding.
    const { run } = gitFileWrite(name, {} as unknown as PluginHostServices)

    await expect(run({ workspaceId: 'ws-1', repo: '', paths: ['a.ts'] })).rejects.toMatchObject({
      code: 'unavailable'
    })
  })
})

describe('partly answered reads', () => {
  const runWith = async (
    name: 'git.status' | 'git.diff',
    params: Record<string, unknown>,
    routes: Record<string, unknown>
  ) => {
    const runtimeRpc = vi.fn(async (method: string, _params?: unknown) => {
      if (!(method in routes)) {
        throw new Error(`unexpected runtime method ${method}`)
      }
      return routes[method]
    })
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the binding reads only the runtimeRpc service.
    const services = { runtimeRpc } as unknown as PluginHostServices
    const prepared = PLUGIN_GIT_HOST_HANDLERS[name].prepare(params)
    if (!prepared.ok) {
      throw new Error(prepared.issue)
    }
    return prepared.execute({
      pluginId: 'plugin-1',
      surface: 'worker',
      services,
      scope: UNSCOPED_PLUGIN_HOST_CALL
    })
  }

  it('refuses a status answer whose read failed instead of reporting a clean checkout', async () => {
    await expect(
      runWith(
        'git.status',
        { workspaceId: 'ws-1', repo: '' },
        {
          'git.status': { entries: [], readError: 'fatal: not a git repository' }
        }
      )
    ).rejects.toMatchObject({
      code: 'action_failed',
      message: "this repository's status could not be read"
    })
  })

  it('refuses a render-limited diff instead of returning empty text', async () => {
    await expect(
      runWith(
        'git.diff',
        { workspaceId: 'ws-1', repo: '', target: 'WIP', path: 'src/a.ts' },
        {
          'git.diff': {
            kind: 'text',
            originalContent: '',
            modifiedContent: '',
            largeDiffRenderLimit: { lines: 120_000 }
          }
        }
      )
    ).rejects.toMatchObject({ code: 'action_failed', message: 'this diff is too large to read' })
  })
})

type GitCommitName = 'git.commit' | 'git.generateCommitMessage'

/** The commit binding plus the runtime calls it makes, for one prepared call. */
function gitCommitBindings(
  name: GitCommitName,
  runtime: (method: string, params: unknown) => Promise<unknown>
) {
  const runtimeRpc = vi.fn<PluginRuntimeRpc>(runtime)
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the binding reads only the runtimeRpc service.
  const services = { runtimeRpc } as unknown as PluginHostServices
  const ctx: PluginHostMethodContext = {
    pluginId: 'plugin-1',
    surface: 'worker',
    services,
    scope: UNSCOPED_PLUGIN_HOST_CALL
  }
  const run = async (params: Record<string, unknown>) => {
    const prepared = PLUGIN_GIT_HOST_HANDLERS[name].prepare(params)
    if (!prepared.ok) {
      throw new Error(prepared.issue)
    }
    return prepared.execute(ctx)
  }
  return { runtimeRpc, run }
}

describe('git.commit', () => {
  const newHead = 'c'.repeat(40)

  it('TC-019-1 commits the named repository and answers the new HEAD', async () => {
    const { runtimeRpc, run } = gitCommitBindings('git.commit', async (method) =>
      method === 'git.commit' ? { success: true } : { items: [{ id: newHead }], hasMore: false }
    )

    await expect(run({ workspaceId: 'ws-1', repo: 'pkg/sub', message: 'fix: x' })).resolves.toEqual(
      { value: { ok: true, sha: newHead } }
    )
    expect(runtimeRpc.mock.calls.map(([method]) => method)).toEqual(['git.commit', 'git.history'])
    expect(runtimeRpc).toHaveBeenCalledWith(
      'git.commit',
      { worktree: 'id:ws-1', repoPath: 'pkg/sub', message: 'fix: x' },
      expect.objectContaining({ plugin: { key: 'plugin-1', name: 'plugin-1' } })
    )
    // The lightest read that answers HEAD through the same repository: one history page.
    expect(runtimeRpc).toHaveBeenCalledWith(
      'git.history',
      { worktree: 'id:ws-1', repoPath: 'pkg/sub', limit: 1, refs: 'head' },
      expect.anything()
    )
  })

  it('TC-019-2 omits repoPath when the commit names the workspace root', async () => {
    const { runtimeRpc, run } = gitCommitBindings('git.commit', async (method) =>
      method === 'git.commit' ? { success: true } : { items: [], hasMore: false }
    )

    // A host that reports no history row commits nothing selectable: `sha` is the honest null.
    await expect(run({ workspaceId: 'ws-1', repo: '', message: 'fix: x' })).resolves.toEqual({
      value: { ok: true, sha: null }
    })
    expect(runtimeRpc).toHaveBeenCalledWith(
      'git.commit',
      { worktree: 'id:ws-1', message: 'fix: x' },
      expect.anything()
    )
    expect(runtimeRpc).toHaveBeenCalledWith(
      'git.history',
      { worktree: 'id:ws-1', limit: 1, refs: 'head' },
      expect.anything()
    )
  })

  it('TC-019-5 answers the commit id the runtime captured, without a second read', async () => {
    const sha = 'a'.repeat(40)
    const { runtimeRpc, run } = gitCommitBindings('git.commit', async () => ({ success: true, sha }))

    await expect(run({ workspaceId: 'ws-1', repo: '', message: 'fix: x' })).resolves.toEqual({
      value: { ok: true, sha }
    })
    expect(runtimeRpc.mock.calls.map(([method]) => method)).toEqual(['git.commit'])
  })

  it('TC-019-6 keeps a completed commit when the history read fails', async () => {
    const { run } = gitCommitBindings('git.commit', async (method) => {
      if (method === 'git.history') {
        throw new Error('paired server disconnected')
      }
      return { success: true }
    })

    // The commit landed; only its id is unknown, so the answer reports it as null.
    await expect(run({ workspaceId: 'ws-1', repo: '', message: 'fix: x' })).resolves.toEqual({
      value: { ok: true, sha: null }
    })
  })

  it('TC-019-3 keeps the reason Git refused the commit and never reads HEAD', async () => {
    const { runtimeRpc, run } = gitCommitBindings('git.commit', async () => ({
      success: false,
      error: 'nothing to commit, working tree clean'
    }))

    await expect(run({ workspaceId: 'ws-1', repo: '', message: 'fix: x' })).rejects.toMatchObject({
      code: 'action_failed',
      message: 'nothing to commit, working tree clean'
    })
    expect(runtimeRpc.mock.calls.map(([method]) => method)).toEqual(['git.commit'])
  })
})

describe('git.generateCommitMessage', () => {
  it('TC-019-1 reads the named repository and projects the generated message', async () => {
    const { runtimeRpc, run } = gitCommitBindings('git.generateCommitMessage', async () => ({
      success: true,
      message: 'fix: x',
      agentLabel: 'Codex'
    }))

    await expect(run({ workspaceId: 'ws-1', repo: 'pkg/sub' })).resolves.toEqual({
      value: { success: true, message: 'fix: x' }
    })
    expect(runtimeRpc).toHaveBeenCalledWith(
      'git.generateCommitMessage',
      { worktree: 'id:ws-1', repoPath: 'pkg/sub' },
      expect.anything()
    )
  })

  it('TC-019-3 keeps the failure reason and the canceled flag, dropping host-only fields', async () => {
    const { run } = gitCommitBindings('git.generateCommitMessage', async () => ({
      success: false,
      error: 'Generation canceled.',
      canceled: true,
      errorCode: 'canceled'
    }))

    await expect(run({ workspaceId: 'ws-1', repo: '' })).resolves.toEqual({
      value: { success: false, error: 'Generation canceled.', canceled: true }
    })
  })

  it('TC-019-4 cuts a generated message at the public result bound instead of failing it', async () => {
    const { run } = gitCommitBindings('git.generateCommitMessage', async () => ({
      success: true,
      message: 'a'.repeat(5000)
    }))

    const answer = await run({ workspaceId: 'ws-1', repo: '' })
    expect(answer?.value).toEqual({ success: true, message: 'a'.repeat(4096) })
    // The answer the worker receives must pass its own result schema.
    expect(
      PLUGIN_HOST_API['git.generateCommitMessage'].result.safeParse(answer?.value).success
    ).toBe(true)
  })
})
