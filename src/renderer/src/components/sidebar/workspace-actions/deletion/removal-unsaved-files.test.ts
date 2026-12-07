import { beforeEach, expect, it, vi } from 'vitest'
import type { AppState } from '@/store/types'

const mocks = vi.hoisted(() => {
  const files: { id: string; filePath: string }[] = []
  return { files, text: new Map<string, string | undefined>(), toastError: vi.fn() }
})

vi.mock('sonner', () => ({ toast: { error: mocks.toastError } }))
vi.mock('@/components/editor/save/flush/removal-unsaved-editor-files', () => ({
  collectRemovalUnsavedFiles: () => mocks.files,
  currentUnsavedText: (_state: unknown, file: { id: string }) => mocks.text.get(file.id)
}))

const { blockRemovalForUnsavedFiles } = await import('./removal-unsaved-files')

// The store is never read: both editor lookups are mocked.
const getState = vi.fn<() => AppState>()
const targets = [{ id: 'repo::/wt' }]

beforeEach(() => {
  mocks.files = [{ id: 'file-a', filePath: '/wt/a.ts' }]
  mocks.text = new Map([['file-a', 'draft']])
  mocks.toastError.mockClear()
})

it('blocks a removal over unsaved text nobody confirmed discarding', () => {
  expect(blockRemovalForUnsavedFiles(getState, targets, 'wt')).toBe(true)
  expect(mocks.toastError).toHaveBeenCalledOnce()
})

it('lets a retry through when the text is exactly what the user confirmed discarding', () => {
  expect(blockRemovalForUnsavedFiles(getState, targets, 'wt', new Map([['file-a', 'draft']]))).toBe(
    false
  )
})

it('blocks a retry when the text changed after the user confirmed discarding it', () => {
  mocks.text.set('file-a', 'draft, edited since')

  expect(blockRemovalForUnsavedFiles(getState, targets, 'wt', new Map([['file-a', 'draft']]))).toBe(
    true
  )
})

it('blocks a dirty file whose text cannot be read, with or without a confirmation', () => {
  mocks.text.set('file-a', undefined)

  expect(blockRemovalForUnsavedFiles(getState, targets, 'wt')).toBe(true)
  expect(blockRemovalForUnsavedFiles(getState, targets, 'wt', new Map())).toBe(true)
})
