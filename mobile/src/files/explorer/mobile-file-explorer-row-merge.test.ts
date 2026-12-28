import { describe, expect, it } from 'vitest'
import { mobileFileExplorerRowsForDisplay } from './mobile-file-explorer-row-merge'
import type { FileExplorerRow } from './file-tree'
import type { UploadRow } from './mobile-file-explorer-upload-queue'

const folderRow = {
  id: 'dir:src',
  relativePath: 'src',
  depth: 0,
  kind: 'directory',
  folder: ''
} as unknown as FileExplorerRow

const upload = {
  id: 'u1',
  parent: 'src',
  name: 'notes.txt',
  status: 'uploading'
} as unknown as UploadRow

describe('mobile file explorer display rows', () => {
  it('keeps upload rows visible while a folder search is showing results', () => {
    const rows = mobileFileExplorerRowsForDisplay({
      filtering: true,
      treeRows: [],
      searchRows: [folderRow],
      uploads: [upload],
      expanded: new Set(['src'])
    })
    expect(rows.map((row) => row.kind)).toEqual(['directory', 'upload'])
    expect(rows[1]?.depth).toBe(1)
  })

  it('surfaces a failed upload above search results when its folder is not listed', () => {
    const rows = mobileFileExplorerRowsForDisplay({
      filtering: true,
      treeRows: [],
      searchRows: [],
      uploads: [{ ...upload, status: 'failed' } as UploadRow],
      expanded: new Set()
    })
    expect(rows.map((row) => row.kind)).toEqual(['upload'])
    expect(rows[0]?.showDestination).toBe(true)
  })
})
