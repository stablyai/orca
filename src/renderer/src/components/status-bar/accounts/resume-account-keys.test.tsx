// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { useState } from 'react'
import { afterEach, expect, it, vi } from 'vitest'
import { DropdownMenu, DropdownMenuContent } from '@/components/ui/dropdown-menu'
import { TooltipProvider } from '@/components/ui/tooltip'
import { AccountSwitchRowItem } from './AccountSwitchRowItem'

afterEach(cleanup)

const onSwitch = vi.fn()

function Picker({ inUse }: { inUse: boolean }): React.JSX.Element {
  const [paused, setPaused] = useState(true)
  return (
    <TooltipProvider>
      <DropdownMenu open modal={false}>
        <DropdownMenuContent>
          <AccountSwitchRowItem label="other" active={false} onSelect={() => onSwitch('other')} />
          <AccountSwitchRowItem
            label="resumed"
            active={inUse}
            disabled={inUse}
            paused={paused}
            onResume={async () => setPaused(false)}
            onSelect={() => onSwitch('resumed')}
          />
        </DropdownMenuContent>
      </DropdownMenu>
    </TooltipProvider>
  )
}

it.each([false, true])(
  'never switches accounts when Enter follows a resume (account in use: %s)',
  async (inUse) => {
    onSwitch.mockClear()
    render(<Picker inUse={inUse} />)
    const user = userEvent.setup()
    screen.getByText('resumed').closest<HTMLElement>('[role=menuitem]')?.focus()
    if (!inUse) {
      await user.keyboard('{ArrowDown}')
    }
    expect(document.activeElement?.getAttribute('aria-label')).toMatch(/^Resume .*: resumed$/)
    await waitFor(() => expect(document.querySelectorAll('[data-highlighted]')).toHaveLength(1))

    await user.keyboard('{Enter}')
    await waitFor(() => expect(screen.queryByText('Paused')).toBeNull())
    expect(document.activeElement).toBe(screen.getByRole('menu'))
    expect(document.querySelector('[data-highlighted]')).toBeNull()
    await user.keyboard('{Enter}{Enter>3/}')
    expect(onSwitch).not.toHaveBeenCalled()

    await user.keyboard('{ArrowDown}{Enter}')
    expect(onSwitch.mock.calls).toEqual([['other']])
  }
)

it('never switches accounts with the rest of a press or key that began on resume', () => {
  onSwitch.mockClear()
  render(<Picker inUse={false} />)
  const row = screen.getByText('resumed').closest<HTMLElement>('[role=menuitem]')!
  const resume = screen.getByRole('menuitem', { name: /^Resume / })
  fireEvent.pointerDown(resume, { pointerId: 1 })
  fireEvent.pointerUp(document.body, { pointerId: 2 })
  fireEvent.pointerUp(row, { pointerId: 1 })
  fireEvent.click(row, { detail: 2 })
  fireEvent.keyDown(row, { key: 'Enter', repeat: true })
  expect(onSwitch).not.toHaveBeenCalled()

  fireEvent.pointerUp(row, { pointerId: 1 })
  expect(onSwitch).toHaveBeenCalledTimes(1)
  fireEvent.pointerDown(resume, { pointerId: 1 })
  fireEvent.pointerCancel(document.body, { pointerId: 1 })
  fireEvent.pointerUp(row, { pointerId: 1 })
  expect(onSwitch).toHaveBeenCalledTimes(2)
})
