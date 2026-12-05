// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import EditorViewToggle, {
  NOTEBOOK_TOO_LARGE_FOR_SOURCE,
  NOTEBOOK_VIEW_MODE_METADATA
} from './EditorViewToggle'

afterEach(cleanup)

it('shows Source disabled for an oversized notebook and explains why', async () => {
  const onChange = vi.fn()
  render(
    <EditorViewToggle
      value="rich"
      modes={['source', 'rich']}
      onChange={onChange}
      metadataOverride={NOTEBOOK_VIEW_MODE_METADATA}
      unavailableModes={NOTEBOOK_TOO_LARGE_FOR_SOURCE}
    />
  )
  const source = screen.getByRole('radio', { name: 'Source' })
  expect(source.getAttribute('aria-disabled')).toBe('true')

  // Neither a click nor the keyboard switches to it.
  fireEvent.click(source)
  source.focus()
  fireEvent.keyDown(source, { key: ' ' })
  fireEvent.keyDown(source, { key: 'Enter' })
  expect(onChange).not.toHaveBeenCalled()

  // It stays focusable, so the reason reaches keyboard and screen-reader users.
  expect(document.activeElement).toBe(source)
  await act(async () => {
    fireEvent.focus(source)
  })
  expect(
    (await screen.findAllByText("Source isn't available for notebooks over 50 MB")).length
  ).toBeGreaterThan(0)

  fireEvent.click(screen.getByRole('radio', { name: 'Notebook' }))
  expect(onChange).not.toHaveBeenCalledWith('source')
})

it('leaves every mode selectable when none is unavailable', () => {
  const onChange = vi.fn()
  render(<EditorViewToggle value="rich" modes={['source', 'rich']} onChange={onChange} />)
  const source = screen.getByRole('radio', { name: 'Source' })
  expect(source.getAttribute('aria-disabled')).toBeNull()
  fireEvent.click(source)
  expect(onChange).toHaveBeenCalledWith('source')
})
