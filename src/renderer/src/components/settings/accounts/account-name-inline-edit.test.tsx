// @vitest-environment happy-dom
import { StrictMode } from 'react'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { AccountNameInlineEdit } from './account-name-inline-edit'

afterEach(() => {
  cleanup()
})

it('stays open under StrictMode and commits a modified draft on unmount', () => {
  const onSave = vi.fn()
  const onCancel = vi.fn()
  const { unmount } = render(
    <StrictMode>
      <AccountNameInlineEdit
        displayName="Work"
        fallbackLabel="alex@example.test"
        onSave={onSave}
        onCancel={onCancel}
      />
    </StrictMode>
  )

  const input = screen.getByRole('textbox', { name: 'Account name' })
  expect(document.activeElement).toBe(input)
  expect(onCancel).not.toHaveBeenCalled()
  expect(onSave).not.toHaveBeenCalled()

  fireEvent.change(input, { target: { value: '  Work (team)  ' } })
  unmount()
  expect(onSave).toHaveBeenCalledTimes(1)
  expect(onSave).toHaveBeenCalledWith('Work (team)')
  expect(onCancel).not.toHaveBeenCalled()
})

it('cancels on Escape without saving on unmount under StrictMode', () => {
  const onSave = vi.fn()
  const onCancel = vi.fn()
  const { unmount } = render(
    <StrictMode>
      <AccountNameInlineEdit
        displayName="Work"
        fallbackLabel="alex@example.test"
        onSave={onSave}
        onCancel={onCancel}
      />
    </StrictMode>
  )

  const input = screen.getByRole('textbox', { name: 'Account name' })
  fireEvent.change(input, { target: { value: 'Draft' } })
  fireEvent.keyDown(input, { key: 'Escape' })
  unmount()
  expect(onCancel).toHaveBeenCalledTimes(1)
  expect(onSave).not.toHaveBeenCalled()
})

it.each(['blur', 'unmount'] as const)(
  'does not overwrite an external rename when an untouched draft settles via %s',
  (exit) => {
    const onSave = vi.fn()
    const onCancel = vi.fn()
    const { rerender, unmount } = render(
      <AccountNameInlineEdit
        displayName="Work"
        fallbackLabel="alex@example.test"
        onSave={onSave}
        onCancel={onCancel}
      />
    )

    rerender(
      <AccountNameInlineEdit
        displayName="Personal"
        fallbackLabel="alex@example.test"
        onSave={onSave}
        onCancel={onCancel}
      />
    )

    if (exit === 'blur') {
      fireEvent.blur(screen.getByRole('textbox', { name: 'Account name' }))
      expect(onCancel).toHaveBeenCalledTimes(1)
    } else {
      unmount()
      expect(onCancel).not.toHaveBeenCalled()
    }
    expect(onSave).not.toHaveBeenCalled()
  }
)
