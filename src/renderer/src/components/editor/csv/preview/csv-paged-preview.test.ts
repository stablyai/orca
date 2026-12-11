import { afterEach, expect, it, vi } from 'vitest'
import { CsvPagedPreview } from './csv-paged-preview'

const stat = vi.hoisted(() => vi.fn())
vi.mock('@/runtime/files/reads/runtime-file-range-client', () => ({
  statRuntimeReadTarget: stat
}))

afterEach(() => vi.unstubAllGlobals())

it('rejects a CSV rewritten without changing its size or modification time', async () => {
  vi.stubGlobal(
    'Worker',
    class {
      terminate(): void {}
    }
  )
  const snapshot = { size: 2_000_000, mtime: 1000, ctime: 1000, isDirectory: false }
  const preview = new CsvPagedPreview({
    readArgs: {
      target: { kind: 'environment', environmentId: 'fixture-host' },
      worktreeId: 'fixture-worktree',
      relativePath: 'data.csv',
      filePath: '/workspace/data.csv'
    },
    snapshot
  })
  try {
    stat.mockResolvedValue(snapshot)
    await preview.validateSnapshot()
    stat.mockResolvedValue({ ...snapshot, ctime: 2000 })
    await expect(preview.validateSnapshot()).rejects.toMatchObject({
      name: 'CsvPreviewError',
      code: 'changed-on-disk'
    })
  } finally {
    preview.close()
  }
})
