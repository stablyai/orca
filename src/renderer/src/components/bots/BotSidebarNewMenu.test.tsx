// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import { BotSidebarNewMenu } from './BotSidebarNewMenu'

afterEach(cleanup)

function renderMenu(options?: {
  withFolders?: boolean
  onNewGroup?: () => void
  canCreateGroup?: boolean
}): void {
  const { withFolders = true, onNewGroup, canCreateGroup } = options ?? {}
  render(
    <TooltipProvider>
      <BotSidebarNewMenu
        open
        onOpenChange={vi.fn()}
        canCreateGroup={canCreateGroup}
        onNewBot={vi.fn()}
        onImport={vi.fn()}
        onNewGroup={onNewGroup}
        onNewFolder={withFolders ? vi.fn() : undefined}
      />
    </TooltipProvider>
  )
}

it('lists bot creation actions without a group chat entry in the main sidebar', () => {
  renderMenu({ withFolders: true })
  expect(screen.getByRole('menuitem', { name: 'New bot' })).toBeTruthy()
  expect(screen.getByRole('menuitem', { name: 'New folder' })).toBeTruthy()
  expect(screen.queryByRole('menuitem', { name: /New group/ })).toBeNull()
})

it('omits New folder when folders are disabled', () => {
  renderMenu({ withFolders: false })
  expect(screen.getByRole('menuitem', { name: 'New bot' })).toBeTruthy()
  expect(screen.queryByRole('menuitem', { name: 'New folder' })).toBeNull()
})

it('renders New group when onNewGroup is provided for popped-out bot windows', () => {
  const onNewGroup = vi.fn()
  renderMenu({ withFolders: false, onNewGroup, canCreateGroup: false })
  const disabledItem = screen.getByRole('menuitem', { name: /New group/ })
  expect(disabledItem.getAttribute('aria-disabled')).toBe('true')
  cleanup()

  renderMenu({ withFolders: false, onNewGroup, canCreateGroup: true })
  const enabledItem = screen.getByRole('menuitem', { name: 'New group' })
  expect(enabledItem.getAttribute('aria-disabled')).not.toBe('true')
  fireEvent.click(enabledItem)
  expect(onNewGroup).toHaveBeenCalledTimes(1)
})
