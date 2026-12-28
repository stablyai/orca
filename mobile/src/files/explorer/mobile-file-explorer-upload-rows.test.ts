import { describe, expect, it } from 'vitest'
import type { FileExplorerRow } from './file-tree'
import type { UploadRow } from './mobile-file-explorer-upload-queue'
import { withUploadRows } from './mobile-file-explorer-upload-rows'

const compactedFolder = {
  id: 'dir:src',
  relativePath: 'src/lib',
  depth: 0,
  kind: 'directory',
  folder: '',
  folderChain: ['src', 'src/lib']
} as unknown as FileExplorerRow

const upload = {
  id: 'u1',
  parent: 'src',
  name: 'a.txt',
  status: 'uploading'
} as unknown as UploadRow

describe('upload rows in a compacted folder chain', () => {
  it('shows an upload to an earlier chain folder beside the row, naming its destination', () => {
    const rows = withUploadRows([compactedFolder], [upload], new Set(['src', 'src/lib']))
    const placed = rows.find((row) => row.kind === 'upload')
    expect(placed).toMatchObject({ depth: 0, showDestination: true, relativePath: 'src/a.txt' })
  })

  it('keeps an upload to the chain tail inside that folder', () => {
    const rows = withUploadRows(
      [compactedFolder],
      [{ ...upload, parent: 'src/lib' } as UploadRow],
      new Set(['src', 'src/lib'])
    )
    const placed = rows.find((row) => row.kind === 'upload')
    expect(placed).toMatchObject({ depth: 1, relativePath: 'src/lib/a.txt' })
    expect('showDestination' in (placed ?? {})).toBe(false)
  })
})
