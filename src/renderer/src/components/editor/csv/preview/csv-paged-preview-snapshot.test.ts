import { beforeEach, describe, expect, it, vi } from 'vitest'
import { CsvPagedPreview } from './csv-paged-preview'

const snapshot = { size: 100, isDirectory: false, mtime: 1_000, ctime: 1_000 }
const stat = vi.fn()

describe('a large CSV rewritten with the same size and modified time', () => {
  beforeEach(() => {
    vi.stubGlobal(
      'Worker',
      class {
        postMessage(): void {}
        terminate(): void {}
      }
    )
    vi.stubGlobal('window', { api: { fs: { stat } } })
  })

  it('is refused, so pages of two versions are never mixed', async () => {
    const preview = new CsvPagedPreview({
      readArgs: { target: { kind: 'local' }, filePath: '/data/big.csv' },
      snapshot
    })
    stat.mockResolvedValue({ ...snapshot })
    await expect(preview.validateSnapshot()).resolves.toBeUndefined()

    stat.mockResolvedValue({ ...snapshot, ctime: 2_000 })
    await expect(preview.validateSnapshot()).rejects.toMatchObject({ code: 'changed-on-disk' })
  })
})
