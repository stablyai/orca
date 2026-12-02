// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { CreateWarningToastBody, type CreateWarningToastBodyProps } from './CreateWarningToastBody'

afterEach(cleanup)

function body(overrides: Partial<CreateWarningToastBodyProps> = {}) {
  const props: CreateWarningToastBodyProps = {
    toastId: 't1',
    cause: 'This host has reached its terminal limit. Close a terminal, then try again.',
    extras: [
      { title: 'Problem starting the setup script', text: 'spawn EACCES' },
      { text: 'Copied 2 of 3 include paths.' }
    ],
    toggle: 'more',
    expanded: false,
    onToggle: vi.fn(),
    ...overrides
  }
  return { props, ...render(<CreateWarningToastBody {...props} />) }
}

describe('CreateWarningToastBody', () => {
  it('names its toggle by its visible label and ties it to the list it opens', () => {
    const { props, rerender } = body()
    const toggle = screen.getByRole('button', { name: 'Show 2 more' })
    expect(toggle.getAttribute('aria-expanded')).toBe('false')
    expect(toggle.hasAttribute('aria-controls')).toBe(false)
    expect(toggle.hasAttribute('aria-label')).toBe(false)
    expect(screen.queryByRole('list')).toBeNull()

    fireEvent.click(toggle)
    expect(props.onToggle).toHaveBeenCalledTimes(1)

    rerender(<CreateWarningToastBody {...props} expanded />)
    const open = screen.getByRole('button', { name: 'Show less' })
    expect(open.getAttribute('aria-expanded')).toBe('true')
    const list = screen.getByRole('list')
    expect(open.getAttribute('aria-controls')).toBe(list.id)
    // Focusable, so a keyboard can scroll a list taller than its cap.
    expect(list.tabIndex).toBe(0)
    const [titled, plain] = screen.getAllByRole('listitem')
    // A title is its own line, with no punctuation joining it to its text.
    expect(titled.firstElementChild?.textContent).toBe('Problem starting the setup script')
    expect(titled.textContent).toBe('Problem starting the setup scriptspawn EACCES')
    expect(plain.textContent).toBe('Copied 2 of 3 include paths.')
  })

  it('says "Show details" for host detail, and shows no toggle without extras', () => {
    body({ cause: '', extras: [{ text: 'spawn EACCES' }], toggle: 'details' })
    expect(screen.getByRole('button', { name: 'Show details' })).toBeTruthy()
    cleanup()
    body({ extras: [], toggle: null })
    expect(screen.queryByRole('button')).toBeNull()
  })

  it("keeps pointer downs from reaching the toast's swipe, while the toggle still clicks", () => {
    const swipe = vi.fn()
    const onToggle = vi.fn()
    render(
      <div onPointerDown={swipe}>
        <CreateWarningToastBody
          toastId="t1"
          cause="Cause text."
          extras={[{ text: 'More.' }]}
          toggle="more"
          expanded
          onToggle={onToggle}
        />
      </div>
    )
    fireEvent.pointerDown(screen.getByText('Cause text.'))
    fireEvent.pointerDown(screen.getByRole('list'))
    const toggle = screen.getByRole('button', { name: 'Show less' })
    fireEvent.pointerDown(toggle)
    fireEvent.click(toggle)
    expect(swipe).not.toHaveBeenCalled()
    expect(onToggle).toHaveBeenCalledTimes(1)
  })
})
