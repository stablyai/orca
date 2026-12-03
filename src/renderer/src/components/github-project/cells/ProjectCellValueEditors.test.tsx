// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { ProjectDateCell } from './ProjectCellValueEditors'

afterEach(cleanup)

it('does not send an edited date when Escape cancels it', () => {
  const onCommit = vi.fn()
  render(<ProjectDateCell value="2026-01-10" editable label="Due" onCommit={onCommit} />)
  const input = screen.getByLabelText<HTMLInputElement>('Due')

  input.focus()
  fireEvent.change(input, { target: { value: '2026-03-05' } })
  fireEvent.keyDown(input, { key: 'Escape' })

  expect(input.value).toBe('2026-01-10')
  expect(document.activeElement).not.toBe(input)
  expect(onCommit).not.toHaveBeenCalled()
})
