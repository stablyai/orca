// @vitest-environment happy-dom

import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'

const unsaved = vi.hoisted(() => ({ count: 0 }))
vi.mock('./use-removal-unsaved-files', () => ({
  useRemovalUnsavedFiles: () =>
    Array.from({ length: unsaved.count }, (_, i) => ({
      id: `file-${i}`,
      filePath: `/repo/file-${i}.ts`,
      relativePath: `file-${i}.ts`
    }))
}))

import { RemovalUnsavedFilesNotice } from './RemovalUnsavedFilesNotice'

afterEach(cleanup)

function listed(count: number): string[] {
  unsaved.count = count
  render(<RemovalUnsavedFilesNotice targets={[]} enabled />)
  return screen.getAllByRole('listitem').map((item) => item.textContent ?? '')
}

it('names a sixth unsaved file rather than "and 1 more"', () => {
  expect(listed(6)).toEqual(Array.from({ length: 6 }, (_, i) => `file-${i}.ts`))
  cleanup()
  const seven = listed(7)
  expect(seven).toHaveLength(6)
  expect(seven.at(-1)).toBe('and 2 more')
})
