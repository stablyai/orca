import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { callRuntimeRpc } from '../../rpc/calls/runtime-rpc-call'
import { getRuntimeGitCommitDiff, getRuntimeGitDiff } from './runtime-git-diff-client'
import type { RuntimeGitContext } from './runtime-git-client-context'

// A diff of a repository inside the workspace must name that repository to the host that reads it.
// The local IPC and the runtime RPC both carry `repoPath`; a call without one stays as it was.

vi.mock('../../rpc/calls/runtime-rpc-call', () => ({ callRuntimeRpc: vi.fn() }))

const commitOid = 'a'.repeat(40)
const diff = {
  kind: 'text' as const,
  originalContent: 'old',
  modifiedContent: 'new',
  originalIsBinary: false as const,
  modifiedIsBinary: false as const
}
const localGit = {
  diff: vi.fn(),
  commitDiff: vi.fn()
}
const localContext: RuntimeGitContext = {
  target: { kind: 'local' },
  worktreeId: null,
  worktreePath: '/work/app'
}
const runtimeContext: RuntimeGitContext = {
  target: { kind: 'environment', environmentId: 'env-1' },
  worktreeId: 'wt-1',
  worktreePath: '/remote/app'
}

beforeEach(() => {
  localGit.diff.mockReset().mockResolvedValue(diff)
  localGit.commitDiff.mockReset().mockResolvedValue(diff)
  vi.mocked(callRuntimeRpc).mockReset().mockResolvedValue(diff)
  vi.stubGlobal('window', { api: { git: localGit } })
})

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('getRuntimeGitDiff', () => {
  it('TC-009-2 sends no repoPath when the diff reads the workspace root', async () => {
    await getRuntimeGitDiff(localContext, { filePath: 'src/a.ts', staged: false })

    const args = localGit.diff.mock.calls[0][0]
    expect(args).toEqual({
      worktreePath: '/work/app',
      filePath: 'src/a.ts',
      staged: false,
      compareAgainstHead: undefined,
      connectionId: undefined
    })
    expect(Object.hasOwn(args, 'repoPath')).toBe(false)
  })

  it('TC-009-1 passes the repository through the local IPC', async () => {
    await getRuntimeGitDiff(localContext, {
      filePath: 'src/a.ts',
      staged: true,
      repoPath: 'pkg/sub'
    })

    expect(localGit.diff.mock.calls[0][0]).toEqual({
      worktreePath: '/work/app',
      filePath: 'src/a.ts',
      staged: true,
      compareAgainstHead: undefined,
      connectionId: undefined,
      repoPath: 'pkg/sub'
    })
  })

  it('TC-009-1 passes the repository through the runtime RPC', async () => {
    await getRuntimeGitDiff(runtimeContext, {
      filePath: 'src/a.ts',
      staged: false,
      repoPath: 'pkg/sub'
    })

    expect(callRuntimeRpc).toHaveBeenCalledWith(
      runtimeContext.target,
      'git.diff',
      { worktree: 'id:wt-1', filePath: 'src/a.ts', staged: false, repoPath: 'pkg/sub' },
      { timeoutMs: 15_000 }
    )
  })
})

describe('getRuntimeGitCommitDiff', () => {
  it('TC-009-2 sends no repoPath when the commit belongs to the workspace root', async () => {
    await getRuntimeGitCommitDiff(localContext, { commitOid, filePath: 'src/a.ts' })

    const args = localGit.commitDiff.mock.calls[0][0]
    expect(args).toEqual({
      worktreePath: '/work/app',
      commitOid,
      parentOid: undefined,
      filePath: 'src/a.ts',
      oldPath: undefined,
      connectionId: undefined
    })
    expect(Object.hasOwn(args, 'repoPath')).toBe(false)
  })

  it('TC-009-1 passes the repository through the local IPC', async () => {
    await getRuntimeGitCommitDiff(localContext, {
      commitOid,
      filePath: 'src/a.ts',
      oldPath: 'src/old.ts',
      repoPath: 'pkg/sub'
    })

    expect(localGit.commitDiff.mock.calls[0][0]).toEqual({
      worktreePath: '/work/app',
      commitOid,
      parentOid: undefined,
      filePath: 'src/a.ts',
      oldPath: 'src/old.ts',
      connectionId: undefined,
      repoPath: 'pkg/sub'
    })
  })

  it('TC-009-1 passes the repository through the runtime RPC', async () => {
    await getRuntimeGitCommitDiff(runtimeContext, {
      commitOid,
      filePath: 'src/a.ts',
      repoPath: 'pkg/sub'
    })

    expect(callRuntimeRpc).toHaveBeenCalledWith(
      runtimeContext.target,
      'git.commitDiff',
      { worktree: 'id:wt-1', commitOid, filePath: 'src/a.ts', repoPath: 'pkg/sub' },
      { timeoutMs: 15_000 }
    )
  })
})
