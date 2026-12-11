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

async function renderMenuItem() {
  const onRun = vi.fn()
  const onEdit = vi.fn()
  const onDelete = vi.fn()
  render(
    <DropdownMenu>
      <DropdownMenuTrigger>Quick commands</DropdownMenuTrigger>
      <DropdownMenuContent>
        <TabBarQuickCommandItem
          entry={entry}
          showHostLabel={false}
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

it('keeps action icons on their button color inside the menu row', async () => {
  await renderMenuItem()
  const row = screen.getByRole('menuitem', { name: 'Run quick command: Build' })
  // The shared menu row mutes every nested svg without a text- class.
  expect(row.className).toContain("[&_svg:not([class*='text-'])]:text-muted-foreground")
  for (const name of ['Copy Build', 'Edit Build', 'Remove Build']) {
    const icon = screen.getByRole('button', { name }).querySelector('svg')
    expect(icon?.getAttribute('class')).toContain('text-current')
  }
})
