// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import type { HostedTerminalQuickCommand } from '@/lib/terminal/quick-commands/use-terminal-quick-command-hosts'
import { TabBarQuickCommandItem } from './TabBarQuickCommandItem'

const entry: HostedTerminalQuickCommand = {
  command: { id: 'qc-1', label: 'Build', command: 'pnpm build', appendEnter: true },
  hostId: 'local',
  hostLabel: 'Local',
  key: 'local:qc-1'
}

afterEach(() => {
  cleanup()
})

async function renderMenuItem(showHostLabel = false) {
  const onRun = vi.fn()
  const onEdit = vi.fn()
  const onDelete = vi.fn()
  render(
    <DropdownMenu>
      <DropdownMenuTrigger>Quick commands</DropdownMenuTrigger>
      <DropdownMenuContent>
        <TabBarQuickCommandItem
          entry={entry}
          showHostLabel={showHostLabel}
          menuItem
          onRun={onRun}
          onEdit={onEdit}
          onDelete={onDelete}
        />
      </DropdownMenuContent>
    </DropdownMenu>
  )
  fireEvent.keyDown(screen.getByRole('button', { name: 'Quick commands' }), { key: 'ArrowDown' })
  await screen.findByRole('menuitem', { name: 'Run quick command: Build' })
  return { onRun, onEdit, onDelete }
}

function clickWithPointer(element: HTMLElement): void {
  fireEvent.pointerDown(element, { pointerType: 'mouse', button: 0 })
  fireEvent.pointerUp(element, { pointerType: 'mouse', button: 0 })
  fireEvent.click(element)
}

it('runs the command when the menu row is clicked', async () => {
  const { onRun } = await renderMenuItem()
  clickWithPointer(screen.getByRole('menuitem', { name: 'Run quick command: Build' }))
  expect(onRun).toHaveBeenCalledTimes(1)
})

it.each([
  ['Edit Build', 'onEdit'],
  ['Remove Build', 'onDelete']
] as const)('clicking %s does not run the command', async (name, handler) => {
  const handlers = await renderMenuItem()
  clickWithPointer(screen.getByRole('button', { name }))
  expect(handlers[handler]).toHaveBeenCalledTimes(1)
  expect(handlers.onRun).not.toHaveBeenCalled()
})

it('exposes the command and displayed host as the menu item description', async () => {
  await renderMenuItem(true)
  expect(
    screen.getByRole('menuitem', {
      name: 'Run quick command: Build',
      description: 'pnpm build Local'
    })
  ).toBe(document.activeElement)
})
