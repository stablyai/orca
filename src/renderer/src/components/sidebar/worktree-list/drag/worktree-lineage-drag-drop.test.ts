import { describe, expect, it } from 'vitest'
import { getReorderUnnestRows } from './worktree-lineage-drag-drop'

const PARENT = 'parent-identity'

describe('getReorderUnnestRows', () => {
  const base = {
    pickedCopies: [{ id: 'child' }],
    sourceGroupIdentities: ['child'],
    folderParentOf: () => undefined,
    worktreeParentOf: (id: string) => (id === 'child' ? PARENT : undefined)
  }

  it('keeps a workspace parent when the drop stays inside it', () => {
    expect(
      getReorderUnnestRows({
        ...base,
        legacyIds: ['child'],
        keepsFolderParent: (parent) => parent === PARENT
      })
    ).toEqual([])
  })

  it('unnests when the drop lands outside the workspace parent', () => {
    expect(
      getReorderUnnestRows({
        ...base,
        legacyIds: ['child'],
        keepsFolderParent: () => false
      })
    ).toEqual(['child'])
  })

  it('unnests a legacy id whose parent is unknown', () => {
    expect(
      getReorderUnnestRows({
        ...base,
        legacyIds: ['child'],
        worktreeParentOf: () => undefined,
        keepsFolderParent: () => true
      })
    ).toEqual(['child'])
  })
})
