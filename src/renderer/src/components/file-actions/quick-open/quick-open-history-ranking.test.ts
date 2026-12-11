import { afterEach, describe, expect, it, vi } from 'vitest'
import { quickOpenListingPathFilter } from '../../../../../shared/quick-open/quick-open-listing-path-filter'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import {
  clearLegacyQuickOpenInventoryCacheForTests,
  validateLegacyQuickOpenRecentCandidates
} from '@/runtime/files/search/runtime-legacy-quick-open-inventory'
import { rankQuickOpenFilesWithHistory } from './quick-open-history-ranking'
import { mergeQuickOpenRecentCandidates } from './quick-open-recent-validation'

vi.mock('@/runtime/rpc/calls/runtime-rpc-call', () => ({ callRuntimeRpc: vi.fn() }))

const nfcPath = '한글폴더/café.md'.normalize('NFC')
const nfdPath = nfcPath.normalize('NFD')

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
    candidatePaths: [nfcPath],
    cache: { current: null },
    key: 'workspace',
    context: { target: { kind: 'local' }, worktreeId: 'wt', worktreePath: '/repo' },
    options: { rootPath: '/repo' },
    cancelled: () => false
  })
}

describe('Quick Open recent file Unicode normalization', () => {
  afterEach(() => {
    clearLegacyQuickOpenInventoryCacheForTests()
    vi.unstubAllGlobals()
  })

  it('ranks an NFD recent file first for empty, NFC, and NFD queries without duplicates', () => {
    const files = ['a/café-other.md'.normalize('NFD'), 'z.md', nfdPath]

    for (const query of ['', 'café'.normalize('NFC'), 'café'.normalize('NFD')]) {
      const paths = rankQuickOpenFilesWithHistory(query, files, [nfcPath]).map((item) => item.path)
      expect(paths[0], query).toBe(nfdPath)
      expect(
        paths.filter((path) => path === nfdPath),
        query
      ).toHaveLength(1)
    }

    expect(
      rankQuickOpenFilesWithHistory('', files, [nfcPath, 'z.md', nfdPath]).map((item) => item.path)
    ).toEqual([nfdPath, 'z.md', 'a/café-other.md'.normalize('NFD')])
  })

  it('prefers an exact match when both NFC and NFD spellings exist, and matches reverse NFD history', () => {
    const both = rankQuickOpenFilesWithHistory('', ['a.md', nfdPath, nfcPath], [nfcPath]).map(
      (item) => item.path
    )
    expect(both).toEqual([nfcPath, 'a.md', nfdPath])

    const reverse = rankQuickOpenFilesWithHistory('', ['a.md', nfcPath], [nfdPath]).map(
      (item) => item.path
    )
    expect(reverse).toEqual([nfcPath, 'a.md'])
  })

  it('validates an NFD recent file past a capped listing on macOS without evicting slots on Linux', async () => {
    const disk = ['b.md', nfdPath]
    const hostList = (platform: NodeJS.Platform) => (candidates: string[]) =>
      disk.filter(quickOpenListingPathFilter([], candidates, platform))

    await expect(mergeRecent(hostList('darwin'), ['a.md'])).resolves.toEqual({
      files: ['a.md', nfdPath],
      truncated: true,
      recentError: undefined
    })

    // On Linux, NFC and NFD can be distinct files: exact matching prevents the twin from consuming another candidate's maxResults slot.
    expect(
      [nfcPath, nfdPath, 'z.md'].filter(quickOpenListingPathFilter([], [nfcPath, 'z.md'], 'linux'))
    ).toEqual([nfcPath, 'z.md'])

    // An older host that only checks exact spellings returns [], which must not drop a listed NFD file.
    await expect(mergeRecent(hostList('linux'), [nfdPath])).resolves.toEqual({
      files: [nfdPath],
      truncated: true,
      recentError: undefined
    })
  })

  it('validates an NFD recent file against a legacy remote inventory', async () => {
    vi.mocked(callRuntimeRpc).mockResolvedValue({
      worktree: 'wt',
      rootPath: '/repo',
      truncated: false,
      totalCount: 2,
      files: ['b.md', nfdPath].map((relativePath) => ({
        relativePath,
        basename: relativePath,
        kind: 'text'
      }))
    })

    await expect(
      validateLegacyQuickOpenRecentCandidates({
        target: { kind: 'environment', environmentId: 'host' },
        worktreeSelector: 'id:wt',
        worktreePath: '/repo',
        excludePaths: undefined,
        candidatePaths: [nfcPath]
      })
    ).resolves.toEqual([nfdPath])
  })
})
