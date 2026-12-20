// @vitest-environment happy-dom
import { act } from 'react'
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { useRefocusAfterBusy } from './use-refocus-after-busy'

beforeEach(() => vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true))
afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

let arm = (): void => {}
function Card({ busy, used }: { busy: boolean; used: boolean }): React.JSX.Element {
  const refocus = useRefocusAfterBusy(busy)
  arm = refocus.arm
  return (
    <div>
      <button ref={refocus.target} disabled={busy}>
        Use another account
      </button>
      {used ? null : <button disabled={busy}>Use me@x.com</button>}
      <input aria-label="Message" />
    </div>
  )
}

it('focuses the menu once the grant ends, not while its button is still disabled', () => {
  const { rerender } = render(<Card busy={false} used={false} />)
  screen.getByRole('button', { name: 'Use me@x.com' }).focus()
  rerender(<Card busy used={false} />)
  act(() => arm())
  // The pressed button goes with the grant; focus falls to the page.
  rerender(<Card busy used />)
  expect(document.activeElement).toBe(document.body)
  rerender(<Card busy={false} used />)
  expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Use another account' }))
})

it('leaves focus where the owner moved it meanwhile', () => {
  const { rerender } = render(<Card busy used={false} />)
  act(() => arm())
  screen.getByRole('textbox', { name: 'Message' }).focus()
  rerender(<Card busy={false} used />)
  expect(document.activeElement).toBe(screen.getByRole('textbox', { name: 'Message' }))
})
