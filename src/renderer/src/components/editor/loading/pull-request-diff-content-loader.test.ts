import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  MAX_RENDERED_DIFF_COMBINED_CHARACTERS,
  MAX_RENDERED_DIFF_LINES_PER_SIDE
} from '#shared/source-control/diff/large-diff-render-limit'
import type { PullRequestDiffSnapshot } from '#shared/editor/views/editor-tab-view-types'
import type { GitHubPRFileContents } from '#shared/github/pull-requests/pull-request-types'
import { createEditorStore } from '@/store/slices/editor/editor-slice-test-harness'
import {
  createPRFileContentCache,
  pullRequestFileContentCache
} from '@/components/github/pr-file-content-cache'
import { loadPullRequestEditorDiffContent } from './pull-request-diff-content-loader'

const { callRuntimeRpcMock } = vi.hoisted(() => ({ callRuntimeRpcMock: vi.fn() }))
vi.mock('@/runtime/rpc/calls/runtime-rpc-call', () => ({ callRuntimeRpc: callRuntimeRpcMock }))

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

function makeContents(
  original: string,
  modified: string,
  extra: Partial<GitHubPRFileContents> = {}
): GitHubPRFileContents {
  return { original, modified, originalIsBinary: false, modifiedIsBinary: false, ...extra }
}

afterEach(() => {
  callRuntimeRpcMock.mockReset()
  vi.unstubAllGlobals()
})

describe('loadPullRequestEditorDiffContent', () => {
  it('loads original and modified contents through the PR file content loader including renames', async () => {
    const loadContents = vi.fn(async () => makeContents('old line\n', 'new line\n'))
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
    expect(
      await loadPullRequestEditorDiffContent(
        { relativePath: 'assets/icon.png', pullRequestDiff: makeSnapshot({ isBinary: true }) },
        { loadContents }
      )
    ).toEqual({
      kind: 'binary',
      originalContent: '',
      modifiedContent: '',
      originalIsBinary: true,
      modifiedIsBinary: true
    })
    expect(loadContents).not.toHaveBeenCalled()

    expect(
      await loadPullRequestEditorDiffContent(
        { relativePath: 'assets/photo.png', pullRequestDiff: makeSnapshot() },
        { loadContents: async () => makeContents('text', '', { modifiedIsBinary: true }) }
      )
    ).toEqual({
      kind: 'binary',
      originalContent: '',
      modifiedContent: '',
      originalIsBinary: false,
      modifiedIsBinary: true
    })
  })

  it('enforces tooLarge sentinels, line-count limits, and combined character limits while pruning large bodies', async () => {
    const cases = [
      {
        contents: makeContents('small', '', { modifiedTooLarge: true }),
        reason: 'character-count'
      },
      {
        contents: makeContents('', '\n'.repeat(MAX_RENDERED_DIFF_LINES_PER_SIDE)),
        reason: 'line-count'
      },
      {
        contents: makeContents('a'.repeat(MAX_RENDERED_DIFF_COMBINED_CHARACTERS + 1), ''),
        reason: 'character-count'
      }
    ] as const
    for (const { contents, reason } of cases) {
      expect(
        await loadPullRequestEditorDiffContent(
          { relativePath: 'dist/large.txt', pullRequestDiff: makeSnapshot() },
          { loadContents: async () => contents }
        )
      ).toMatchObject({
        kind: 'text',
        originalContent: '',
        modifiedContent: '',
        largeDiffRenderLimit: { limited: true, reason }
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
      .mockResolvedValueOnce(makeContents('a\n', 'b\n'))
    vi.stubGlobal('window', { api: { gh: { prFileContents } } })

    const cache = createPRFileContentCache()
    const file = { relativePath: 'src/retry.ts', pullRequestDiff: makeSnapshot() }
    await expect(
      loadPullRequestEditorDiffContent(file, { loadContents: cache.load })
    ).rejects.toThrow('GitHub rate limit exceeded')
    expect(
      await loadPullRequestEditorDiffContent(file, {
        wakeWslDistro: true,
        loadContents: cache.load
      })
    ).toMatchObject({ kind: 'text', originalContent: 'a\n', modifiedContent: 'b\n' })
    expect(prFileContents).toHaveBeenCalledTimes(2)
    await loadPullRequestEditorDiffContent(file, { loadContents: cache.load })
    expect(prFileContents).toHaveBeenCalledTimes(2)
  })

  it('isolates cold and warm local vs paired/SSH twins through the real pullRequestFileContentCache when sourceContext is omitted', async () => {
    const prFileContents = vi.fn(async (args: { sourceContext?: { hostId?: string } | null }) =>
      args.sourceContext?.hostId === 'ssh:box-1'
        ? makeContents('ssh-old\n', 'ssh-new\n')
        : makeContents('local-old\n', 'local-new\n')
    )
    callRuntimeRpcMock.mockResolvedValue(makeContents('paired-old\n', 'paired-new\n'))
    vi.stubGlobal('window', { api: { gh: { prFileContents } } })

    const pr = {
      repoId: 'repo-1',
      repoPath: '/repo',
      prNumber: 42,
      baseSha: '1111111111111111111111111111111111111111',
      headSha: '2222222222222222222222222222222222222222'
    }
    const store = createEditorStore()
    store
      .getState()
      .openPullRequestFileDiff(
        'wt-1',
        '/repo',
        { path: 'src/cold.ts', status: 'modified' },
        pr,
        'ts',
        {
          runtimeEnvironmentId: 'paired'
        }
      )
    // Cold paired open routes through paired RPC and never calls local window.api.gh.prFileContents.
    expect(
      await loadPullRequestEditorDiffContent(store.getState().openFiles[0]!, {
        loadContents: pullRequestFileContentCache.load
      })
    ).toMatchObject({ originalContent: 'paired-old\n', modifiedContent: 'paired-new\n' })
    expect(prFileContents).not.toHaveBeenCalled()
    expect(callRuntimeRpcMock).toHaveBeenCalledWith(
      { kind: 'environment', environmentId: 'paired' },
      'github.prFileContents',
      expect.objectContaining({ repo: 'repo-1', prNumber: 42, path: 'src/cold.ts' }),
      expect.any(Object)
    )

    // Warm local entry never satisfies paired or SSH twins through the real singleton cache.
    const entry = { path: 'index.ts', status: 'modified' as const }
    store.getState().openPullRequestFileDiff('wt-1', '/repo', entry, pr, 'ts')
    store
      .getState()
      .openPullRequestFileDiff('wt-1', '/repo', entry, pr, 'ts', { runtimeEnvironmentId: 'paired' })
    const [, localTab, pairedTab] = store.getState().openFiles
    expect(await loadPullRequestEditorDiffContent(localTab!)).toMatchObject({
      originalContent: 'local-old\n'
    })
    expect(await loadPullRequestEditorDiffContent(pairedTab!)).toMatchObject({
      originalContent: 'paired-old\n'
    })
    expect(prFileContents).toHaveBeenCalledTimes(1)
    expect(callRuntimeRpcMock).toHaveBeenCalledTimes(2)

    // Direct loader calls without snapshot sourceContext still isolate paired and SSH owners.
    const rawLocal = { relativePath: 'src/raw.ts', pullRequestDiff: makeSnapshot() }
    await loadPullRequestEditorDiffContent(rawLocal)
    expect(
      await loadPullRequestEditorDiffContent({ ...rawLocal, runtimeEnvironmentId: 'paired' })
    ).toMatchObject({ originalContent: 'paired-old\n' })
    expect(prFileContents).toHaveBeenCalledTimes(2)
    expect(callRuntimeRpcMock).toHaveBeenCalledTimes(3)
    expect(
      await loadPullRequestEditorDiffContent({ ...rawLocal, externalSshTargetId: 'box-1' })
    ).toMatchObject({ originalContent: 'ssh-old\n' })
    expect(prFileContents).toHaveBeenLastCalledWith(
      expect.objectContaining({
        sourceContext: expect.objectContaining({ provider: 'github', hostId: 'ssh:box-1' })
      })
    )
  })
})
