// @vitest-environment happy-dom
import { act, cleanup, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, expect, it } from 'vitest'
import { DropdownMenu, DropdownMenuContent } from '@/components/ui/dropdown-menu'
import { TooltipProvider } from '@/components/ui/tooltip'
import { AccountSwitchRowItem } from '../status-bar/accounts/AccountSwitchRowItem'

afterEach(cleanup)

function openRow(active: boolean): HTMLElement {
  render(
    <TooltipProvider delayDuration={0}>
      <DropdownMenu open modal={false}>
        <DropdownMenuContent>
          <AccountSwitchRowItem label="backup@example.test" active={active} paused />
        </DropdownMenuContent>
      </DropdownMenu>
    </TooltipProvider>
  )
  return screen.getByRole('menuitem', { name: /backup@example/ })
}

it.each([
  [false, 'Paused from automatic switching'],
  [true, 'In use, paused from automatic switching']
])(
  'says why an account is marked, by pointer and by keyboard (in use: %s)',
  async (active, text) => {
    const row = openRow(active)
    expect(row.textContent).toContain(text)
    expect(row.querySelectorAll('svg')).toHaveLength(1)
    expect(row.querySelectorAll('svg.lucide-check')).toHaveLength(active ? 1 : 0)

    const user = userEvent.setup()
    await user.hover(row.querySelector('svg')!.parentElement!)
    expect((await screen.findByRole('tooltip')).textContent).toBe(text)
    await user.unhover(row.querySelector('svg')!.parentElement!)
    act(() => row.blur())
    expect(screen.queryByRole('tooltip')).toBeNull()

    await user.keyboard('{ArrowDown}')
    act(() => row.focus())
    expect((await screen.findByRole('tooltip')).textContent).toBe(text)
    await user.keyboard('{Escape}')
    expect(screen.queryByRole('tooltip')).toBeNull()
    expect(row.isConnected).toBe(true)
  }
)
