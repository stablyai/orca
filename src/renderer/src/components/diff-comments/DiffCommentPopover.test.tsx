// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { DiffCommentPopover } from './DiffCommentPopover'

afterEach(cleanup)

describe('DiffCommentPopover submission lock', () => {
  it('locks the textarea and blocks cancel while a note submission is in flight', async () => {
    let resolveSubmit: (() => void) | undefined
    const onCancel = vi.fn()
    const onSubmit = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          resolveSubmit = resolve
        })
    )

    render(<DiffCommentPopover lineNumber={12} top={40} onCancel={onCancel} onSubmit={onSubmit} />)

    const textarea = screen.getByPlaceholderText<HTMLTextAreaElement>('Add note for the AI')
    const cancelButton = screen.getByRole<HTMLButtonElement>('button', { name: 'Cancel' })

    fireEvent.change(textarea, { target: { value: 'Check error handling' } })
    fireEvent.click(screen.getByRole('button', { name: 'Add note' }))

    expect(onSubmit).toHaveBeenCalledWith('Check error handling')
    expect(textarea.readOnly).toBe(true)
    expect(cancelButton.disabled).toBe(true)

    fireEvent.keyDown(textarea, { key: 'Escape' })
    fireEvent.click(cancelButton)
    expect(onCancel).not.toHaveBeenCalled()

    resolveSubmit?.()

    await waitFor(() => {
      expect(textarea.readOnly).toBe(false)
      expect(cancelButton.disabled).toBe(false)
    })

    fireEvent.keyDown(textarea, { key: 'Escape' })
    expect(onCancel).toHaveBeenCalledTimes(1)
  })
})
