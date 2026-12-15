// @vitest-environment happy-dom
import { renderHook } from '@testing-library/react'
import { expect, it } from 'vitest'
import type { DiffSection } from '../../diff/sections/diff-section-types'
import { useCombinedDiffSectionRowKeys } from './use-combined-diff-section-row-keys'

function createSection(index: number): DiffSection {
  return {
    key: `unstaged:file-${index}.ts`,
    path: `file-${index}.ts`,
    status: 'modified',
    area: 'unstaged',
    originalContent: '',
    modifiedContent: '',
    collapsed: false,
    loading: false,
    dirty: false,
    diffResult: null,
    largeDiffRenderLimit: null
  }
}

it('keeps row keys but bumps the restore token when one section refreshes its content', () => {
  const sections = Array.from({ length: 200 }, (_, index) => createSection(index))
  const { result, rerender } = renderHook(useCombinedDiffSectionRowKeys, {
    initialProps: { generation: 0, sections }
  })
  const before = result.current

  const refreshed = [...sections]
  refreshed[7] = { ...createSection(7), contentGeneration: 1 }
  rerender({ generation: 0, sections: refreshed })

  // A row-key change would remount the row and drop its open note draft.
  expect(result.current.rowKeys).toEqual(before.rowKeys)
  expect(result.current.structureRevision).toBe(before.structureRevision + 1)
})
