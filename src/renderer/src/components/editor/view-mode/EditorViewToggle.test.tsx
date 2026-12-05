// @vitest-environment happy-dom
import { cleanup, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, expect, it, vi } from 'vitest'
import EditorViewToggle, {
  NOTEBOOK_TOO_LARGE_FOR_SOURCE,
  NOTEBOOK_VIEW_MODE_METADATA
} from './EditorViewToggle'

afterEach(cleanup)

function renderToggle(unavailable: boolean) {
  const onChange = vi.fn()
  render(
    <EditorViewToggle
      value="rich"
      modes={['source', 'rich', 'changes']}
      onChange={onChange}
      metadataOverride={NOTEBOOK_VIEW_MODE_METADATA}
      unavailableModes={unavailable ? NOTEBOOK_TOO_LARGE_FOR_SOURCE : undefined}
    />
  )
  return {
    onChange,
    source: screen.getByRole('radio', { name: 'Source' }),
    notebook: screen.getByRole('radio', { name: 'Notebook' })
  }
}

it('shows Source disabled for an oversized notebook, explains why, and never switches to it', async () => {
  const user = userEvent.setup()
  const { onChange, source, notebook } = renderToggle(true)
  expect(source.getAttribute('aria-disabled')).toBe('true')

  await user.click(source)
  expect(onChange).not.toHaveBeenCalled()

  // Keyboard users reach it by arrowing from the selected mode, then hear the reason.
  notebook.focus()
  await user.keyboard('{ArrowLeft}')
  expect(document.activeElement).toBe(source)
  expect(
    (await screen.findAllByText("Source isn't available for notebooks over 50 MB")).length
  ).toBeGreaterThan(0)
  await user.keyboard(' ')
  await user.keyboard('{Enter}')
  expect(onChange).not.toHaveBeenCalled()

  // The other modes still switch, by keyboard and by pointer.
  await user.keyboard('{ArrowRight}{ArrowRight}')
  await user.keyboard(' ')
  expect(onChange).toHaveBeenLastCalledWith('changes')
  await user.click(notebook)
  expect(onChange).not.toHaveBeenCalledWith('source')
})

it('switches to Source by keyboard and pointer when it is available', async () => {
  const user = userEvent.setup()
  const { onChange, source, notebook } = renderToggle(false)
  expect(source.getAttribute('aria-disabled')).toBeNull()

  notebook.focus()
  await user.keyboard('{ArrowLeft}')
  await user.keyboard(' ')
  expect(onChange).toHaveBeenLastCalledWith('source')
  onChange.mockClear()
  await user.click(source)
  expect(onChange).toHaveBeenLastCalledWith('source')
})
