// @vitest-environment happy-dom
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import { BotSidebarNewMenu } from './BotSidebarNewMenu'

afterEach(cleanup)

function renderMenu(canCreateGroup: boolean, hideNewGroupWhenUnavailable = false): void {
  render(
    <TooltipProvider>
      <BotSidebarNewMenu
        open
        onOpenChange={vi.fn()}
        canCreateGroup={canCreateGroup}
        hideNewGroupWhenUnavailable={hideNewGroupWhenUnavailable}
        onNewBot={vi.fn()}
        onImport={vi.fn()}
        onNewGroup={vi.fn()}
        onNewFolder={vi.fn()}
      />
    </TooltipProvider>
  )
}

it('keeps one disabled group row under two bots, its reason in the name instead of an inline hint', () => {
  renderMenu(false)
  const row = screen.getByRole('menuitem', {
    name: 'New group chat. A group needs at least two bots.'
  })
  expect(row.getAttribute('aria-disabled')).toBe('true')
  expect(screen.queryByText('A group needs at least two bots.')).toBeNull()
  expect(screen.queryByText(/Create at least two bots/)).toBeNull()
})

it('offers an enabled group row once two bots exist', () => {
  renderMenu(true)
  const row = screen.getByRole('menuitem', { name: 'New group chat' })
  expect(row.getAttribute('aria-disabled')).toBeNull()
})

it('still hides the group row in a popped-out bot window under two bots', () => {
  renderMenu(false, true)
  expect(screen.queryByRole('menuitem', { name: /New group chat/ })).toBeNull()
})
