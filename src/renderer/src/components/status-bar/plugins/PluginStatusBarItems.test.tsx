// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import type { ActivePluginCommand } from '@/store/plugins/catalog/plugin-contribution-catalog'
import type { ActivePluginStatusBarItem } from '@/store/plugins/status-bar/plugin-status-bar-items'
import { PluginStatusBarItems } from './PluginStatusBarItems'

const mocks = vi.hoisted(() => {
  const hoisted: {
    items: ActivePluginStatusBarItem[]
    state: {
      activeWorktreeId: string | null
      keybindingSnapshot: { floatingWorkspaceShortcutsActive?: boolean } | null
      settings: Record<string, unknown>
    }
    executePluginCommand: ReturnType<
      typeof vi.fn<(command: ActivePluginCommand, source: string) => Promise<unknown>>
    >
  } = {
    items: [],
    state: {
      activeWorktreeId: 'wt-1',
      keybindingSnapshot: null,
      settings: {}
    },
    executePluginCommand:
      vi.fn<(command: ActivePluginCommand, source: string) => Promise<unknown>>()
  }
  return hoisted
})

vi.mock('@/store/index', () => ({
  useAppStore: (selector: (state: typeof mocks.state) => unknown) => selector(mocks.state)
}))
vi.mock('@/store', () => ({
  useAppStore: (selector: (state: typeof mocks.state) => unknown) => selector(mocks.state)
}))
vi.mock('@/store/plugins/status-bar/plugin-status-bar-items', () => ({
  usePluginStatusBarItems: () => mocks.items
}))
vi.mock('@/lib/plugins/commands/plugin-command-execution', () => ({
  executePluginCommand: (command: ActivePluginCommand, source: string) =>
    mocks.executePluginCommand(command, source)
}))

function makeCommand(overrides: Partial<ActivePluginCommand> = {}): ActivePluginCommand {
  return {
    pluginKey: 'sample.plugin',
    pluginName: 'Sample Plugin',
    id: 'openPanel',
    title: 'Open Panel',
    context: 'global',
    handler: { type: 'worker' },
    keybindings: [],
    ...overrides
  }
}

function makeItem(overrides: Partial<ActivePluginStatusBarItem> = {}): ActivePluginStatusBarItem {
  return {
    key: 'sample.plugin/status-item',
    pluginName: 'Sample Plugin',
    text: 'Drafts',
    alignment: 'right',
    tone: 'neutral',
    tooltip: 'Open drafts',
    command: makeCommand(),
    ...overrides
  }
}

function renderStatusBarItems(): ReturnType<typeof render> {
  return render(
    <TooltipProvider>
      <PluginStatusBarItems />
    </TooltipProvider>
  )
}

beforeEach(() => {
  mocks.items = []
  mocks.state = {
    activeWorktreeId: 'wt-1',
    keybindingSnapshot: null,
    settings: {}
  }
  mocks.executePluginCommand.mockReset()
  mocks.executePluginCommand.mockResolvedValue(undefined)
})

afterEach(cleanup)

describe('PluginStatusBarItems', () => {
  it('prevents default on mousedown and runs the command once on click for an available item', () => {
    const command = makeCommand()
    mocks.items = [makeItem({ command })]
    renderStatusBarItems()

    const button = screen.getByRole('button', { name: 'Drafts, Open drafts' })
    const mouseDown = new MouseEvent('mousedown', { bubbles: true, cancelable: true })
    fireEvent(button, mouseDown)
    expect(mouseDown.defaultPrevented).toBe(true)

    fireEvent.click(button)
    expect(mocks.executePluginCommand).toHaveBeenCalledTimes(1)
    expect(mocks.executePluginCommand).toHaveBeenCalledWith(command, 'plugin-palette')
  })

  it('prevents default on mousedown and does not run the command for an unavailable item', () => {
    mocks.state.activeWorktreeId = null
    mocks.items = [
      makeItem({
        command: makeCommand({ id: 'workspaceAction', context: 'workspace' })
      })
    ]
    renderStatusBarItems()

    const button = screen.getByRole('button', {
      name: 'Drafts, Open drafts · Needs an open workspace'
    })
    expect(button.getAttribute('aria-disabled')).toBe('true')
    expect(button.getAttribute('data-pressable')).toBe('false')

    const mouseDown = new MouseEvent('mousedown', { bubbles: true, cancelable: true })
    fireEvent(button, mouseDown)
    expect(mouseDown.defaultPrevented).toBe(true)

    fireEvent.click(button)
    expect(mocks.executePluginCommand).not.toHaveBeenCalled()
  })

  it('renders a span rather than a button when the item has no command', () => {
    mocks.items = [makeItem({ text: 'Synced', tooltip: 'Sync status', command: null })]
    renderStatusBarItems()

    expect(screen.queryByRole('button')).toBeNull()
    const item = screen.getByLabelText('Sync status')
    expect(item.tagName).toBe('SPAN')
  })

  it('remains keyboard focusable and runs the command on Enter and Space', async () => {
    const user = userEvent.setup()
    const command = makeCommand()
    mocks.items = [makeItem({ command })]
    renderStatusBarItems()

    const button = screen.getByRole('button', { name: 'Drafts, Open drafts' })
    button.focus()
    expect(document.activeElement).toBe(button)

    await user.keyboard('{Enter}')
    expect(mocks.executePluginCommand).toHaveBeenCalledTimes(1)
    expect(mocks.executePluginCommand).toHaveBeenLastCalledWith(command, 'plugin-palette')

    await user.keyboard(' ')
    expect(mocks.executePluginCommand).toHaveBeenCalledTimes(2)
    expect(mocks.executePluginCommand).toHaveBeenLastCalledWith(command, 'plugin-palette')
  })
})
