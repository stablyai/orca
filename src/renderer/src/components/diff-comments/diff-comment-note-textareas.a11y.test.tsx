// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { DiffCommentCard } from './DiffCommentCard'

afterEach(cleanup)

describe('diff comment note textareas have accessible names', () => {
  it('names the edit-note textarea', () => {
    render(<DiffCommentCard lineNumber={9} body="Existing note" onSubmitEdit={async () => true} />)
    fireEvent.click(screen.getByRole('button', { name: 'Edit note' }))
    expect(screen.getByRole('textbox', { name: 'Edit note' })).toBeTruthy()
  })
})
