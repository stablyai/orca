import { describe, expect, it } from 'vitest'
import type { TreeNode } from './file-tree'
import type { UploadRow } from './mobile-file-explorer-upload-queue'
import { withUploadRows } from './mobile-file-explorer-upload-rows'

const upload = (parent: string, name: string): UploadRow => ({
  id: `${parent}/${name}`,
  parent,
  name,
  byteLength: 1,
  status: 'uploading',
  batch: 'test'
})

const compactFolder: TreeNode = {
  id: 'dir:com',
  name: 'app',
  relativePath: 'com/example/app',
  depth: 0,
  kind: 'directory',
  folderChain: ['com', 'com/example', 'com/example/app']
}

describe('file explorer upload rows', () => {
  it('shows uploads for every folder in an open compact chain', () => {
    const merged = withUploadRows(
      [compactFolder],
      [
        upload('com', 'a.txt'),
        upload('com/example', 'b.txt'),
        upload('com/example/app', 'c.txt'),
        upload('other', 'd.txt')
      ],
      new Set(['com', 'com/example', 'com/example/app'])
    )

    expect(merged.map(({ kind, depth, relativePath }) => ({ kind, depth, relativePath }))).toEqual([
      { kind: 'directory', depth: 0, relativePath: 'com/example/app' },
      { kind: 'upload', depth: 1, relativePath: 'com/a.txt' },
      { kind: 'upload', depth: 1, relativePath: 'com/example/b.txt' },
      { kind: 'upload', depth: 1, relativePath: 'com/example/app/c.txt' }
    ])
  })

  it('hides uploads while a compact chain is closed', () => {
    const merged = withUploadRows(
      [compactFolder],
      [upload('com/example/app', 'c.txt')],
      new Set(['com/example/app'])
    )

    expect(merged).toEqual([compactFolder])
  })
})
