import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  MAX_RENDERED_DIFF_COMBINED_CHARACTERS,
  MAX_RENDERED_DIFF_LINES_PER_SIDE
} from '#shared/source-control/diff/large-diff-render-limit'
import type { PullRequestDiffSnapshot } from '#shared/editor/views/editor-tab-view-types'
import type { GitHubPRFileContents } from '#shared/github/pull-requests/pull-request-types'
import { createPRFileContentCache } from '@/components/github/pr-file-content-cache'
import { loadPullRequestEditorDiffContent } from './pull-request-diff-content-loader'

function makeSnapshot(overrides: Partial<PullRequestDiffSnapshot> = {}): PullRequestDiffSnapshot {
  return {
    provider: 'github',
    repoId: 'repo-1',
    repoPath: '/repo',
    prNumber: 42,
    prRepo: { owner: 'stablyai', repo: 'orca' },
    baseSha: '1111111111111111111111111111111111111111',
    headSha: '2222222222222222222222222222222222222222',
    fileStatus: 'modified',
    compareVersion:
      '1111111111111111111111111111111111111111:2222222222222222222222222222222222222222',
    ...overrides
  }
}

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('loadPullRequestEditorDiffContent', () => {
  it('loads original and modified contents through the PR file content loader including renames', async () => {
    const loadContents = vi.fn(async (): Promise<GitHubPRFileContents> => ({
      original: 'old line\n',
      modified: 'new line\n',
      originalIsBinary: false,
      modifiedIsBinary: false
    }))

    const result = await loadPullRequestEditorDiffContent(
      {
        relativePath: 'src/renamed.ts',
        branchOldPath: 'src/original.ts',
        pullRequestDiff: makeSnapshot({ fileStatus: 'renamed', oldPath: 'src/original.ts' })
      },
      { wakeWslDistro: true, loadContents }
    )

    expect(loadContents).toHaveBeenCalledWith({
      repoPath: '/repo',
      repoId: 'repo-1',
      sourceContext: undefined,
      prNumber: 42,
      prRepo: { owner: 'stablyai', repo: 'orca' },
      file: {
        path: 'src/renamed.ts',
        oldPath: 'src/original.ts',
        status: 'renamed',
        additions: 0,
        deletions: 0,
        isBinary: false
      },
      headSha: '2222222222222222222222222222222222222222',
      baseSha: '1111111111111111111111111111111111111111',
      wakeWslDistro: true
    })
    expect(result).toMatchObject({
      kind: 'text',
      originalContent: 'old line\n',
      modifiedContent: 'new line\n',
      originalIsBinary: false,
      modifiedIsBinary: false,
      largeDiffRenderLimit: { limited: false }
    })
  })

  it('skips RPC for binary entries and returns a non-image binary result when prFileContents flags binary', async () => {
    const loadContents = vi.fn()
    const skipped = await loadPullRequestEditorDiffContent(
      {
        relativePath: 'assets/icon.png',
        pullRequestDiff: makeSnapshot({ isBinary: true })
      },
      { loadContents }
    )
    expect(loadContents).not.toHaveBeenCalled()
    expect(skipped).toEqual({
      kind: 'binary',
      originalContent: '',
      modifiedContent: '',
      originalIsBinary: true,
      modifiedIsBinary: true
    })

    const binaryFromRemote = await loadPullRequestEditorDiffContent(
      {
        relativePath: 'assets/photo.png',
        pullRequestDiff: makeSnapshot()
      },
      {
        loadContents: async () => ({
          original: 'text before becoming binary',
          modified: '',
          originalIsBinary: false,
          modifiedIsBinary: true
        })
      }
    )
    expect(binaryFromRemote).toEqual({
      kind: 'binary',
      originalContent: '',
      modifiedContent: '',
      originalIsBinary: false,
      modifiedIsBinary: true
    })
  })

  it('enforces tooLarge sentinels, line-count limits, and combined character limits while pruning large bodies', async () => {
    const overflowSentinel = await loadPullRequestEditorDiffContent(
      { relativePath: 'dist/bundle.js', pullRequestDiff: makeSnapshot() },
      {
        loadContents: async () => ({
          original: 'small',
          modified: '',
          originalIsBinary: false,
          modifiedIsBinary: false,
          modifiedTooLarge: true
        })
      }
    )
    expect(overflowSentinel.kind).toBe('text')
    if (overflowSentinel.kind === 'text') {
      expect(overflowSentinel.originalContent).toBe('')
      expect(overflowSentinel.modifiedContent).toBe('')
      expect(overflowSentinel.largeDiffRenderLimit).toMatchObject({
        limited: true,
        reason: 'character-count'
      })
    }

    const tooManyLines = '\n'.repeat(MAX_RENDERED_DIFF_LINES_PER_SIDE)
    const lineLimited = await loadPullRequestEditorDiffContent(
      { relativePath: 'generated.csv', pullRequestDiff: makeSnapshot() },
      {
        loadContents: async () => ({
          original: '',
          modified: tooManyLines,
          originalIsBinary: false,
          modifiedIsBinary: false
        })
      }
    )
    expect(lineLimited.kind).toBe('text')
    if (lineLimited.kind === 'text') {
      expect(lineLimited.modifiedContent).toBe('')
      expect(lineLimited.largeDiffRenderLimit).toMatchObject({
        limited: true,
        reason: 'line-count'
      })
    }

    const tooManyChars = 'a'.repeat(MAX_RENDERED_DIFF_COMBINED_CHARACTERS + 1)
    const charLimited = await loadPullRequestEditorDiffContent(
      { relativePath: 'huge.json', pullRequestDiff: makeSnapshot() },
      {
        loadContents: async () => ({
          original: tooManyChars,
          modified: '',
          originalIsBinary: false,
          modifiedIsBinary: false
        })
      }
    )
    expect(charLimited.kind).toBe('text')
    if (charLimited.kind === 'text') {
      expect(charLimited.originalContent).toBe('')
      expect(charLimited.largeDiffRenderLimit).toMatchObject({
        limited: true,
        reason: 'character-count'
      })
    }
  })

  it('rejects missing metadata or SHAs and evicts failed cache reads so Retry succeeds', async () => {
    await expect(loadPullRequestEditorDiffContent({ relativePath: 'src/app.ts' })).rejects.toThrow(
      'Missing pull request comparison for diff tab.'
    )

    await expect(
      loadPullRequestEditorDiffContent({
        relativePath: 'src/app.ts',
        pullRequestDiff: makeSnapshot({ headSha: '' })
      })
    ).rejects.toThrow('Diff unavailable because the PR commit SHAs are missing.')

    const prFileContents = vi
      .fn<() => Promise<GitHubPRFileContents>>()
      .mockRejectedValueOnce(new Error('GitHub rate limit exceeded'))
      .mockResolvedValueOnce({
        original: 'a\n',
        modified: 'b\n',
        originalIsBinary: false,
        modifiedIsBinary: false
      })
    vi.stubGlobal('window', { api: { gh: { prFileContents } } })

    const cache = createPRFileContentCache()
    const file = { relativePath: 'src/retry.ts', pullRequestDiff: makeSnapshot() }

    await expect(
      loadPullRequestEditorDiffContent(file, { loadContents: cache.load })
    ).rejects.toThrow('GitHub rate limit exceeded')

    const retried = await loadPullRequestEditorDiffContent(file, {
      wakeWslDistro: true,
      loadContents: cache.load
    })
    expect(retried).toMatchObject({
      kind: 'text',
      originalContent: 'a\n',
      modifiedContent: 'b\n'
    })
    expect(prFileContents).toHaveBeenCalledTimes(2)

    // Subsequent open hits the warm cache without another IPC call.
    await loadPullRequestEditorDiffContent(file, { loadContents: cache.load })
    expect(prFileContents).toHaveBeenCalledTimes(2)
  })
})
