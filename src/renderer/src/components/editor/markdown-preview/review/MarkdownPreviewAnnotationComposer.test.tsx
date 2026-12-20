// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { MarkdownPreviewAnnotationComposer } from './MarkdownPreviewAnnotationComposer'

afterEach(cleanup)

describe('MarkdownPreviewAnnotationComposer submission lock', () => {
  it('locks the textarea and ignores Escape while a note submission is in flight', async () => {
    let resolveSubmit: ((ok: boolean) => void) | undefined
    const onCancel = vi.fn()
    const onSubmit = vi.fn(
      () =>
        new Promise<boolean>((resolve) => {
          resolveSubmit = resolve
        })
    )

    render(
      <MarkdownPreviewAnnotationComposer lineNumber={5} onCancel={onCancel} onSubmit={onSubmit} />
    )

    const textarea = screen.getByPlaceholderText<HTMLTextAreaElement>('Add note for the AI')
    const cancelButton = screen.getByRole<HTMLButtonElement>('button', { name: 'Cancel' })

    fireEvent.change(textarea, { target: { value: 'Clarify section' } })
    fireEvent.click(screen.getByRole('button', { name: 'Add note' }))

    expect(onSubmit).toHaveBeenCalledWith('Clarify section')
    expect(textarea.readOnly).toBe(true)
    expect(cancelButton.disabled).toBe(true)

    fireEvent.keyDown(textarea, { key: 'Escape' })
    expect(onCancel).not.toHaveBeenCalled()

    resolveSubmit?.(false)

    await waitFor(() => {
      expect(textarea.readOnly).toBe(false)
      expect(cancelButton.disabled).toBe(false)
    })

    fireEvent.keyDown(textarea, { key: 'Escape' })
    expect(onCancel).toHaveBeenCalledTimes(1)
  })
})
