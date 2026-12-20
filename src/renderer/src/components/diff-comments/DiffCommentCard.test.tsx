// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { DiffCommentCard } from './DiffCommentCard'

afterEach(cleanup)

describe('DiffCommentCard edit submission lock', () => {
  it('locks the edit textarea and ignores Escape while saving an edit', async () => {
    let resolveEdit: ((ok: boolean) => void) | undefined
    const onSubmitEdit = vi.fn(
      () =>
        new Promise<boolean>((resolve) => {
          resolveEdit = resolve
        })
    )

    render(<DiffCommentCard lineNumber={8} body="Original note" onSubmitEdit={onSubmitEdit} />)

    fireEvent.click(screen.getByRole('button', { name: 'Edit note' }))

    const textarea = screen.getByRole<HTMLTextAreaElement>('textbox')
    const cancelButton = screen.getByRole<HTMLButtonElement>('button', { name: 'Cancel' })

    fireEvent.change(textarea, { target: { value: 'Updated note' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))

    expect(onSubmitEdit).toHaveBeenCalledWith('Updated note')
    expect(textarea.readOnly).toBe(true)
    expect(cancelButton.disabled).toBe(true)

    fireEvent.keyDown(textarea, { key: 'Escape' })
    expect(screen.getByRole<HTMLTextAreaElement>('textbox').value).toBe('Updated note')

    resolveEdit?.(false)

    await waitFor(() => {
      expect(textarea.readOnly).toBe(false)
      expect(cancelButton.disabled).toBe(false)
    })

    fireEvent.keyDown(textarea, { key: 'Escape' })
    expect(screen.queryByRole('textbox')).toBeNull()
    expect(screen.getByText('Original note')).not.toBeNull()
  })
})
