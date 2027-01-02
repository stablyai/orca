import { expect, it } from 'vitest'
import { updateScopedCodeViewerContent } from './mobile-markdown-code-viewer-state'

it('updates the open block as its streaming code changes', () => {
  const active = { sourceKey: 'row-1:12', content: 'const value =' }

  expect(updateScopedCodeViewerContent(active, 'row-1:12', 'const value = 1;')).toEqual({
    sourceKey: 'row-1:12',
    content: 'const value = 1;'
  })
})

it('ignores updates from a different block', () => {
  const active = { sourceKey: 'row-1:12', content: 'const value =' }

  expect(updateScopedCodeViewerContent(active, 'row-2:4', 'other block')).toBe(active)
})
