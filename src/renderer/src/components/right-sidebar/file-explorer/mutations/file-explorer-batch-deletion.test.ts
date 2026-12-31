import { expect, it } from 'vitest'
import type { TreeNode } from '@/lib/files/explorer/file-explorer-types'
import { selectDeletionRoots } from './file-explorer-batch-deletion'

function row(path: string, isDirectory = true): TreeNode {
  return { path, name: path, relativePath: path, isDirectory, depth: 1 }
}

it('keeps distinct POSIX Unicode-spelling siblings as deletion roots', () => {
  const composed = row('/repo/caf\u00e9')
  const decomposed = row('/repo/cafe\u0301')
  const child = row('/repo/caf\u00e9/a.txt', false)
  const siblingFile = row('/repo/cafe\u0301/a.txt', false)

  expect(selectDeletionRoots([composed, decomposed])).toEqual([composed, decomposed])
  expect(selectDeletionRoots([composed, child, siblingFile])).toEqual([composed, siblingFile])
  expect(selectDeletionRoots([composed, child])).toEqual([composed])
})
