import { afterEach, describe, expect, it, vi } from 'vitest'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { worktreeHostFoldsUnicodeSpellings } from '@/runtime/hosts/platform/worktree-host-folds-unicode-spellings'
import { validateLegacyQuickOpenRecentCandidates } from '@/runtime/files/search/runtime-legacy-quick-open-inventory'
import { rankQuickOpenFilesWithHistory } from './quick-open-history-ranking'
import { mergeQuickOpenRecentCandidates } from './quick-open-recent-validation'

vi.mock('@/runtime/rpc/calls/runtime-rpc-call', () => ({ callRuntimeRpc: vi.fn() }))
vi.mock('@/runtime/hosts/platform/worktree-host-folds-unicode-spellings', () => ({
  worktreeHostFoldsUnicodeSpellings: vi.fn()
}))

const typed = '한글폴더/노트.md'.normalize('NFC')
const onDisk = typed.normalize('NFD')

function mergeRecent(listFiles: (candidates: string[]) => string[], listed: string[]) {
  vi.stubGlobal('window', {
    setTimeout,
    api: {
      fs: {
        listFiles: async (args: { candidatePaths: string[] }) => listFiles(args.candidatePaths)
      }
    }
  })
  return mergeQuickOpenRecentCandidates({
    result: { files: listed, truncated: true },
    candidatePaths: [typed],
    cache: { current: null },
    key: 'workspace',
    context: { target: { kind: 'local' }, worktreeId: 'wt', worktreePath: '/repo' },
    options: { rootPath: '/repo' },
    cancelled: () => false
  })
}

describe('Quick Open recent files saved with another Unicode spelling', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('boosts the listed NFD file once and still prefers an exact one', () => {
    const history = [typed, 'a.md', onDisk]
    const rank = (files: string[]) =>
      rankQuickOpenFilesWithHistory('', files, history, () => true).map((item) => item.path)

    expect(rank(['z.md', 'a.md', onDisk])).toEqual([onDisk, 'a.md', 'z.md'])
    expect(rank(['z.md', onDisk, typed])).toEqual([typed, onDisk, 'z.md'])
  })

  it('does not hand a deleted file its twin where the two can be different files', () => {
    const rank = (matchComposed: boolean) =>
      rankQuickOpenFilesWithHistory('', ['a.md', onDisk], [typed, 'a.md'], () => matchComposed).map(
        (item) => item.path
      )

    expect(rank(false)).toEqual(['a.md', onDisk])
    expect(rank(true)).toEqual([onDisk, 'a.md'])
  })

  it("accepts the host's other spelling and keeps a listed file the host does not return", async () => {
    await expect(mergeRecent(() => [onDisk], ['a.md'])).resolves.toEqual({
      files: ['a.md', onDisk],
      truncated: true,
      recentError: undefined
    })
    // An exact-only host returns nothing here, which must not drop a file already listed.
    await expect(mergeRecent(() => [], [onDisk])).resolves.toEqual({
      files: [onDisk],
      truncated: true,
      recentError: undefined
    })
  })

  it('validates against the full inventory of a host without candidate support', async () => {
    vi.mocked(callRuntimeRpc).mockResolvedValue({
      worktree: 'wt',
      rootPath: '/repo',
      truncated: false,
      totalCount: 2,
      files: ['b.md', onDisk].map((relativePath) => ({
        relativePath,
        basename: relativePath,
        kind: 'text'
      }))
    })

    const validate = () =>
      validateLegacyQuickOpenRecentCandidates({
        target: { kind: 'environment', environmentId: 'host' },
        worktreeId: 'wt',
        worktreePath: '/repo',
        excludePaths: undefined,
        candidatePaths: [typed]
      })

    vi.mocked(worktreeHostFoldsUnicodeSpellings).mockReturnValue(true)
    await expect(validate()).resolves.toEqual([onDisk])
    // The workspace's own host decides, which may be an SSH target behind the paired server.
    expect(worktreeHostFoldsUnicodeSpellings).toHaveBeenLastCalledWith('wt', '/repo')
    vi.mocked(worktreeHostFoldsUnicodeSpellings).mockReturnValue(false)
    await expect(validate()).resolves.toEqual([])
  })
})
