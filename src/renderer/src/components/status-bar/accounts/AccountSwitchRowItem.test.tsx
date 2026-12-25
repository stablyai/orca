// @vitest-environment happy-dom
import { cleanup, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, expect, it, vi } from 'vitest'
import { DropdownMenu, DropdownMenuContent } from '@/components/ui/dropdown-menu'
import { TooltipProvider } from '@/components/ui/tooltip'
import { AccountSwitchRowItem } from './AccountSwitchRowItem'

afterEach(cleanup)

it.each([
  ['p', 'personal@example.test'],
  ['b', 'backup@example.test']
])('switches to the account whose name starts with the typed "%s"', async (key, expected) => {
  const onSwitch = vi.fn()
  render(
    <TooltipProvider>
      <DropdownMenu open modal={false}>
        <DropdownMenuContent>
          {['current@example.test', 'backup@example.test', 'personal@example.test'].map((name) => (
            <AccountSwitchRowItem
              key={name}
              label={name}
              active={name.startsWith('current')}
              paused={name.startsWith('backup')}
              onSelect={() => onSwitch(name)}
            />
          ))}
        </DropdownMenuContent>
      </DropdownMenu>
    </TooltipProvider>
  )
  screen.getByRole('menuitem', { name: /current@example/ }).focus()
  const user = userEvent.setup()
  await user.keyboard(key)
  await vi.waitFor(() => expect(document.activeElement?.textContent).toContain(expected))
  await user.keyboard('{Enter}')
  expect(onSwitch.mock.calls).toEqual([[expected]])
})
