// @vitest-environment happy-dom
import { act, cleanup, render } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { Dialog, DialogContent, DialogTitle, DialogTrigger } from '@/components/ui/dialog'
import { markOverlayExitInterrupted } from './overlay-focus-ownership'

afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

function DialogWithTrigger({
  open,
  onCloseAutoFocus
}: {
  open: boolean
  onCloseAutoFocus?: (event: Event) => void
}) {
  return (
    <Dialog open={open}>
      <DialogTrigger>Open</DialogTrigger>
      <DialogContent
        aria-describedby={undefined}
        showCloseButton={false}
        onCloseAutoFocus={onCloseAutoFocus}
      >
        <DialogTitle>Confirm</DialogTitle>
        <input />
      </DialogContent>
      <input />
    </Dialog>
  )
}

it.each([
  { interrupted: true, claimed: true, expected: 'input' },
  { interrupted: true, claimed: false, expected: 'trigger' },
  { interrupted: false, claimed: true, expected: 'trigger' }
])(
  'returns focus to the $expected after close (interrupted=$interrupted, claimed=$claimed)',
  ({ interrupted, claimed, expected }) => {
    vi.useFakeTimers()
    const { getByRole, rerender } = render(<DialogWithTrigger open={false} />)
    const trigger = getByRole('button')
    const input = getByRole('textbox')
    trigger.focus()
    rerender(<DialogWithTrigger open />)
    if (interrupted) {
      markOverlayExitInterrupted(getByRole('dialog'))
    }
    rerender(<DialogWithTrigger open={false} />)
    if (claimed) {
      input.focus()
    }
    act(() => {
      vi.runOnlyPendingTimers()
    })
    expect(document.activeElement).toBe(expected === 'trigger' ? trigger : input)
  }
)

it('prevents default before custom onCloseAutoFocus runs after an interrupted exit', () => {
  vi.useFakeTimers()
  let sawDefaultPrevented: boolean | null = null
  const handleCloseAutoFocus = (event: Event) => {
    sawDefaultPrevented = event.defaultPrevented
    if (event.defaultPrevented) {
      return
    }
    event.preventDefault()
    trigger.focus()
  }
  const { getByRole, rerender } = render(
    <DialogWithTrigger open={false} onCloseAutoFocus={handleCloseAutoFocus} />
  )
  const trigger = getByRole('button')
  const input = getByRole('textbox')
  trigger.focus()
  rerender(<DialogWithTrigger open onCloseAutoFocus={handleCloseAutoFocus} />)
  markOverlayExitInterrupted(getByRole('dialog'))
  rerender(<DialogWithTrigger open={false} onCloseAutoFocus={handleCloseAutoFocus} />)
  input.focus()
  act(() => {
    vi.runOnlyPendingTimers()
  })
  expect(sawDefaultPrevented).toBe(true)
  expect(document.activeElement).toBe(input)
})
