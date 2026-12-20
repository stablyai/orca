// @vitest-environment happy-dom
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import { BotSidebarNewMenu } from './BotSidebarNewMenu'

afterEach(cleanup)

function renderMenu(canCreateGroup: boolean): void {
  render(
    <TooltipProvider>
      <BotSidebarNewMenu
        open
        onOpenChange={vi.fn()}
        canCreateGroup={canCreateGroup}
        onNewBot={vi.fn()}
        onImport={vi.fn()}
        onNewGroup={vi.fn()}
        onNewFolder={vi.fn()}
      />
    </TooltipProvider>
  )
}

it('hides the group chat row and its mention until there are two bots', () => {
  renderMenu(false)
  expect(screen.queryByRole('menuitem', { name: 'New group chat' })).toBeNull()
  expect(screen.queryByText(/at least two bots/)).toBeNull()
  expect(screen.getByRole('button', { name: 'New bot or folder', hidden: true })).toBeTruthy()
})

it('shows an enabled group chat row once two bots exist', () => {
  renderMenu(true)
  const row = screen.getByRole('menuitem', { name: 'New group chat' })
  expect(row.getAttribute('aria-disabled')).toBeNull()
  expect(
    screen.getByRole('button', { name: 'New bot, group chat or folder', hidden: true })
  ).toBeTruthy()
})
