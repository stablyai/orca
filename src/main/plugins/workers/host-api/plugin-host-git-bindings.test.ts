import { describe, expect, it, vi } from 'vitest'
import { PLUGIN_GIT_HOST_HANDLERS } from './plugin-host-git-bindings'
import {
  projectGitHistoryAnswer,
  projectGitRefsAnswer,
  projectGitStatusAnswer
} from './plugin-host-git-projections'
import { PLUGIN_GIT_SUBJECT_MAX_LENGTH } from '../../../../shared/plugins/workers/plugin-host-api-git'
import {
  PluginHostCallError,
  pluginHostCallRevoked,
  UNSCOPED_PLUGIN_HOST_CALL
} from './plugin-host-call-scope'
import type { PluginHostCallScope } from './plugin-host-call-scope'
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

const commitOid = 'a'.repeat(40)
const parentOid = 'b'.repeat(40)

/** The bound handler plus the renderer and runtime calls it makes, for one prepared call. */
function editorOpenDiff(answer?: unknown, scope: PluginHostCallScope = UNSCOPED_PLUGIN_HOST_CALL) {
  const runtimeRpc = vi.fn().mockResolvedValue(answer)
  const openDiff = vi.fn(async () => {})
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the handlers under test read only runtimeRpc and renderer from this services bag.
  const services = {
    runtimeRpc,
    renderer: {
      openDiff,
      openFile: vi.fn(),
      runAction: vi.fn(),
      openFolderWorkspace: vi.fn()
    }
  } as unknown as PluginHostServices
  const ctx: PluginHostMethodContext = {
    pluginId: 'plugin-1',
    surface: 'worker',
    services,
    scope
  }
  const prepare = (params: Record<string, unknown>) =>
    PLUGIN_GIT_HOST_HANDLERS['editor.openDiff'].prepare(params)
  const run = async (params: Record<string, unknown>) => {
    const prepared = prepare(params)
    if (!prepared.ok) {
      throw new Error(prepared.issue)
    }
    return prepared.execute(ctx)
  }
  return { runtimeRpc, openDiff, prepare, run }
}

describe('editor.openDiff commit source', () => {
  it('TC-002-1 opens the commit diff with the canonical compare and the changed entry', async () => {
    const entry = { path: 'src/a.ts', status: 'R', oldPath: 'src/old.ts', added: 2, removed: 1 }
    const { runtimeRpc, openDiff, run } = editorOpenDiff({
      summary: { commitOid, parentOid, compareRef: parentOid, baseRef: parentOid, status: 'ready' },
      entries: [entry]
    })

    const result = await run({
      workspaceId: 'ws-1',
      repo: 'pkg/sub',
      path: 'src/a.ts',
      target: commitOid
    })

    expect(result).toEqual({ value: { opened: true } })
    expect(runtimeRpc).toHaveBeenCalledWith(
      'git.commitCompare',
      { worktree: 'id:ws-1', repoPath: 'pkg/sub', commitId: commitOid },
      {}
    )
    expect(openDiff).toHaveBeenCalledWith({
      kind: 'open-diff',
      workspaceId: 'ws-1',
      repo: 'pkg/sub',
      path: 'src/a.ts',
      source: {
        kind: 'commit',
        compare: { commitOid, parentOid, compareRef: parentOid, baseRef: parentOid },
        entry
      }
    })
  })

  it('TC-002-3 refuses a commit Git cannot compare without asking the renderer', async () => {
    const { openDiff, run } = editorOpenDiff({
      summary: { commitOid, parentOid, compareRef: parentOid, baseRef: parentOid, status: 'error' },
      entries: [{ path: 'src/a.ts', status: 'M' }]
    })

    await expect(
      run({ workspaceId: 'ws-1', repo: '', path: 'src/a.ts', target: commitOid })
    ).rejects.toMatchObject({ code: 'action_failed' })
    expect(openDiff).not.toHaveBeenCalled()
  })

  it('TC-002-3 refuses a file outside the commit without asking the renderer', async () => {
    const { openDiff, run } = editorOpenDiff({
      summary: { commitOid, parentOid, compareRef: parentOid, baseRef: parentOid, status: 'ready' },
      entries: [{ path: 'src/other.ts', status: 'M' }]
    })

    await expect(
      run({ workspaceId: 'ws-1', repo: '', path: 'src/a.ts', target: commitOid })
    ).rejects.toMatchObject({ code: 'action_failed' })
    expect(openDiff).not.toHaveBeenCalled()
  })

  it('TC-002-4 refuses a root commit: no parent means no diff to open', async () => {
    const { openDiff, run } = editorOpenDiff({
      summary: {
        commitOid,
        parentOid: null,
        compareRef: parentOid,
        baseRef: parentOid,
        status: 'ready'
      },
      entries: [{ path: 'src/a.ts', status: 'A' }]
    })

    await expect(
      run({ workspaceId: 'ws-1', repo: '', path: 'src/a.ts', target: commitOid })
    ).rejects.toMatchObject({ code: 'action_failed' })
    expect(openDiff).not.toHaveBeenCalled()
  })

  it('TC-002-5 matches the commit entry by its canonical path', async () => {
    const entry = { path: 'src/a.ts', status: 'M' }
    const { openDiff, run } = editorOpenDiff({
      summary: { commitOid, parentOid, compareRef: parentOid, baseRef: parentOid, status: 'ready' },
      entries: [entry]
    })

    const result = await run({
      workspaceId: 'ws-1',
      repo: '',
      path: 'src//./a.ts',
      target: commitOid
    })

    expect(result).toEqual({ value: { opened: true } })
    expect(openDiff).toHaveBeenCalledWith({
      kind: 'open-diff',
      workspaceId: 'ws-1',
      repo: '',
      path: 'src/a.ts',
      source: {
        kind: 'commit',
        compare: { commitOid, parentOid, compareRef: parentOid, baseRef: parentOid },
        entry
      }
    })
  })

  it('TC-002-6 opens no tab when the plugin lost approval while the commit was read', async () => {
    let active = true
    const scope: PluginHostCallScope = {
      assertActive: () => {
        if (!active) {
          throw pluginHostCallRevoked()
        }
      }
    }
    const { runtimeRpc, openDiff, run } = editorOpenDiff(undefined, scope)
    runtimeRpc.mockImplementation(async () => {
      active = false
      return {
        summary: {
          commitOid,
          parentOid,
          compareRef: parentOid,
          baseRef: parentOid,
          status: 'ready'
        },
        entries: [{ path: 'src/a.ts', status: 'M' }]
      }
    })

    await expect(
      run({ workspaceId: 'ws-1', repo: '', path: 'src/a.ts', target: commitOid })
    ).rejects.toMatchObject({ code: 'consent_required' })
    expect(openDiff).not.toHaveBeenCalled()
  })
})

describe('editor.openDiff working-tree source', () => {
  it('TC-003-1 opens the staged diff without reading Git', async () => {
    const { runtimeRpc, openDiff, run } = editorOpenDiff()

    await run({ workspaceId: 'ws-1', repo: '', path: 'src/a.ts', target: 'WIP', staged: true })

    expect(runtimeRpc).not.toHaveBeenCalled()
    expect(openDiff).toHaveBeenCalledWith({
      kind: 'open-diff',
      workspaceId: 'ws-1',
      repo: '',
      path: 'src/a.ts',
      source: { kind: 'worktree', staged: true }
    })
  })

  it('TC-003-2 treats an absent staged flag as unstaged', async () => {
    const { openDiff, run } = editorOpenDiff()

    await run({ workspaceId: 'ws-1', repo: '', path: 'src/a.ts', target: 'WIP' })

    expect(openDiff).toHaveBeenCalledWith({
      kind: 'open-diff',
      workspaceId: 'ws-1',
      repo: '',
      path: 'src/a.ts',
      source: { kind: 'worktree', staged: false }
    })
  })

  it('TC-003-3 opens the working-tree diff by the canonical path', async () => {
    const { openDiff, run } = editorOpenDiff()

    await run({ workspaceId: 'ws-1', repo: '', path: 'src/./a.ts', target: 'WIP' })

    expect(openDiff).toHaveBeenCalledWith({
      kind: 'open-diff',
      workspaceId: 'ws-1',
      repo: '',
      path: 'src/a.ts',
      source: { kind: 'worktree', staged: false }
    })
  })

  it('TC-003-4 refuses staged together with a commit target before running anything', () => {
    const { runtimeRpc, openDiff, prepare } = editorOpenDiff()

    expect(
      prepare({ workspaceId: 'ws-1', repo: '', path: 'src/a.ts', target: commitOid, staged: true })
        .ok
    ).toBe(false)
    expect(runtimeRpc).not.toHaveBeenCalled()
    expect(openDiff).not.toHaveBeenCalled()
  })
})

it('keeps the call error a plugin sees as a host call failure', async () => {
  const { run } = editorOpenDiff({
    summary: { commitOid, parentOid, compareRef: parentOid, baseRef: parentOid, status: 'error' },
    entries: []
  })

  await expect(
    run({ workspaceId: 'ws-1', repo: '', path: 'src/a.ts', target: commitOid })
  ).rejects.toBeInstanceOf(PluginHostCallError)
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
        repoPath: '.',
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
        repoPath: '.',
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
