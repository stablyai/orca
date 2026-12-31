import { afterEach, describe, expect, it, vi } from 'vitest'
import { loadChangedFileDiff, toChangedFileDiff } from './load-changed-file-diff'
import {
  changedFilesSource,
  changedFilesSourceKey,
  type ChangedFilesTarget
} from './open-changed-file'

const text = (originalContent: string, modifiedContent: string) => ({
  kind: 'text' as const,
  originalContent,
  modifiedContent,
  originalIsBinary: false as const,
  modifiedIsBinary: false as const
})

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('toChangedFileDiff', () => {
  // Parsing runs on the window's own thread, so a huge file would freeze it.
  it('never parses a file past the display limit, even from a host that sent no limit', () => {
    const huge = text('', 'x\n'.repeat(120_001))
    expect(toChangedFileDiff(huge, { path: 'pnpm-lock.yaml' }, 'k')).toEqual({
      kind: 'too-large',
      reason: 'render'
    })
  })

  it('keeps the whole file, so hidden lines can be opened', () => {
    const lines = Array.from({ length: 60 }, (_, index) => `line ${index}`)
    const original = lines.join('\n')
    lines[30] = 'changed'
    const loaded = toChangedFileDiff(text(original, lines.join('\n')), { path: 'a.ts' }, 'k')
    expect(loaded.kind === 'diff' && loaded.diff.isPartial).toBe(false)
    expect(loaded.kind === 'diff' && loaded.diff.additionLines).toHaveLength(60)
  })
})

describe('changedFilesSourceKey', () => {
  const pullRequest = { repoId: 'r', repoPath: '/repo', prNumber: 12, baseSha: 'b1', headSha: 'h1' }
  const compare = (
    status: 'loading' | 'ready',
    mergeBase: string | null,
    headOid: string | null
  ) => ({
    baseRef: 'main',
    baseOid: 'b1',
    compareRef: 'HEAD',
    headOid,
    mergeBase,
    changedFiles: 1,
    status
  })
  const keyOf = (target: Pick<ChangedFilesTarget, 'branchCompare' | 'pullRequest'>) =>
    changedFilesSourceKey({ worktreeId: 'wt-1', worktreePath: '/repo', ...target })

  it('reads files again once the worktree takes over from GitHub, not for a compare it ignores', () => {
    const fallback = keyOf({ pullRequest, branchCompare: compare('loading', null, null) })
    expect(keyOf({ pullRequest, branchCompare: compare('ready', 'm1', 'h1') })).not.toBe(fallback)
    expect(keyOf({ pullRequest, branchCompare: compare('ready', 'm1', 'unpushed') })).toBe(fallback)
  })

  it('reads files again when the merge base moves under the same head', () => {
    const before = keyOf({ pullRequest, branchCompare: compare('ready', 'm1', 'h1') })
    expect(keyOf({ pullRequest, branchCompare: compare('ready', 'm2', 'h1') })).not.toBe(before)
  })
})

describe('loadChangedFileDiff', () => {
  it('keeps files waiting without starting reads while branch compare is loading, then loads once ready', async () => {
    const branchDiff = vi.fn(async () => text('const a = 1\n', 'const a = 2\n'))
    vi.stubGlobal('window', {
      api: { git: { branchDiff } },
      setTimeout: globalThis.setTimeout.bind(globalThis),
      clearTimeout: globalThis.clearTimeout.bind(globalThis)
    })

    const entry = { path: 'src/a.ts', status: 'modified' as const, added: 1, removed: 1 }
    const baseTarget: Omit<ChangedFilesTarget, 'branchCompare'> = {
      worktreeId: 'wt-1',
      worktreePath: '/repo',
      pullRequest: null,
      placement: { executionHostId: 'local' }
    }
    const loadingTarget: ChangedFilesTarget = {
      ...baseTarget,
      branchCompare: {
        baseRef: 'main',
        baseOid: null,
        compareRef: 'HEAD',
        headOid: null,
        mergeBase: null,
        changedFiles: 1,
        status: 'loading'
      }
    }

    expect(changedFilesSource(loadingTarget)).toEqual({ kind: 'loading' })
    await expect(loadChangedFileDiff(loadingTarget, entry, false)).resolves.toEqual({
      kind: 'waiting'
    })
    expect(branchDiff).not.toHaveBeenCalled()

    const readyTarget: ChangedFilesTarget = {
      ...baseTarget,
      branchCompare: {
        baseRef: 'main',
        baseOid: '1111111111111111111111111111111111111111',
        compareRef: 'HEAD',
        headOid: '2222222222222222222222222222222222222222',
        mergeBase: '1111111111111111111111111111111111111111',
        changedFiles: 1,
        status: 'ready'
      }
    }

    expect(changedFilesSource(readyTarget)).toEqual({
      kind: 'branch',
      branchCompare: readyTarget.branchCompare
    })
    const loaded = await loadChangedFileDiff(readyTarget, entry, false)
    expect(branchDiff).toHaveBeenCalledTimes(1)
    expect(loaded.kind).toBe('diff')
    expect(loaded.kind === 'diff' && loaded.diff.hunks).toHaveLength(1)
  })
})
