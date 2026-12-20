import { describe, expect, it, vi } from 'vitest'
import {
  beginPendingEditorRevealRequest,
  scheduleCrossFileEditorReveal
} from './pending-editor-reveal-request'

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((res) => {
    resolve = res
  })
  return { promise, resolve }
}

describe('scheduleCrossFileEditorReveal', () => {
  it('ignores an earlier slow async reveal once a newer jump starts', async () => {
    const firstOpen = deferred<string | undefined>()
    const setMarkdownViewMode = vi.fn()
    const setPendingEditorReveal = vi.fn()
    const onFirstAborted = vi.fn()

    scheduleCrossFileEditorReveal({
      opened: firstOpen.promise,
      filePath: '/repo/README.md',
      language: 'markdown',
      line: 12,
      column: 1,
      matchLength: 4,
      setMarkdownViewMode,
      setPendingEditorReveal,
      onAborted: onFirstAborted
    })

    scheduleCrossFileEditorReveal({
      opened: 'file-b',
      filePath: '/repo/src/b.ts',
      language: 'typescript',
      line: 40,
      column: 3,
      matchLength: 0,
      setMarkdownViewMode,
      setPendingEditorReveal
    })

    firstOpen.resolve('file-readme')
    await firstOpen.promise
    await Promise.resolve()

    expect(onFirstAborted).toHaveBeenCalledTimes(1)
    expect(setMarkdownViewMode).not.toHaveBeenCalled()
    expect(setPendingEditorReveal).toHaveBeenCalledTimes(1)
    expect(setPendingEditorReveal).toHaveBeenCalledWith({
      fileId: 'file-b',
      filePath: '/repo/src/b.ts',
      line: 40,
      column: 3,
      matchLength: 0,
      lfPosition: true
    })
  })

  it('ignores an in-flight reveal invalidated by another reveal surface', async () => {
    const slowOpen = deferred<string | undefined>()
    const setMarkdownViewMode = vi.fn()
    const setPendingEditorReveal = vi.fn()
    const onAborted = vi.fn()

    scheduleCrossFileEditorReveal({
      opened: slowOpen.promise,
      filePath: '/repo/docs.md',
      language: 'markdown',
      line: 8,
      column: 2,
      matchLength: 0,
      setMarkdownViewMode,
      setPendingEditorReveal,
      onAborted
    })

    beginPendingEditorRevealRequest()
    slowOpen.resolve('file-docs')
    await slowOpen.promise
    await Promise.resolve()

    expect(onAborted).toHaveBeenCalledTimes(1)
    expect(setMarkdownViewMode).not.toHaveBeenCalled()
    expect(setPendingEditorReveal).not.toHaveBeenCalled()
  })

  it('applies the reveal and switches Markdown to source when it is still latest', async () => {
    const open = deferred<string | undefined>()
    const setMarkdownViewMode = vi.fn()
    const setPendingEditorReveal = vi.fn()
    const onApplied = vi.fn()

    scheduleCrossFileEditorReveal({
      opened: open.promise,
      filePath: '/repo/guide.md',
      language: 'markdown',
      line: 5,
      column: 1,
      matchLength: 3,
      setMarkdownViewMode,
      setPendingEditorReveal,
      onApplied
    })

    open.resolve('file-guide')
    await open.promise
    await Promise.resolve()

    expect(setMarkdownViewMode).toHaveBeenCalledWith('file-guide', 'source')
    expect(setPendingEditorReveal).toHaveBeenCalledWith({
      fileId: 'file-guide',
      filePath: '/repo/guide.md',
      line: 5,
      column: 1,
      matchLength: 3,
      lfPosition: true,
      onApplied
    })
  })
})
