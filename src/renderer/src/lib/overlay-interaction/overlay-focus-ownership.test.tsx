// @vitest-environment happy-dom
import { act, cleanup, render } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { Dialog, DialogContent, DialogTitle, DialogTrigger } from '@/components/ui/dialog'
import { markOverlayExitInterrupted } from './overlay-focus-ownership'

afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

function DialogWithTrigger({ open }: { open: boolean }) {
  return (
    <Dialog open={open}>
      <DialogTrigger>Open</DialogTrigger>
      <DialogContent aria-describedby={undefined} showCloseButton={false}>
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
