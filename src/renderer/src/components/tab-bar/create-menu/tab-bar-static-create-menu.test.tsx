// @vitest-environment happy-dom
import { cleanup, fireEvent, render } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { DropdownMenu, DropdownMenuContent, DropdownMenuTrigger } from '../../ui/dropdown-menu'
import { TooltipProvider } from '../../ui/tooltip'
import type { BotHomeOffers } from '../../../../../shared/bots/bot-agent-choices'
import type { TabBarProps } from '../tab-bar-props'
import { TabBarStaticCreateMenu } from './tab-bar-static-create-menu'

beforeEach(() => {
  vi.stubGlobal('api', { ui: { setShortcutRecorderFocused: () => {} } })
})
afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

function renderMenu(workspaceTabs: BotHomeOffers['workspaceTabs']) {
  const noop = (): void => {}
  const props: TabBarProps = {
    tabs: [],
    activeTabId: null,
    worktreeId: 'workspace',
    expandedPaneByTabId: {},
    onActivate: noop,
    onClose: noop,
    onCloseOthers: noop,
    onCloseToRight: noop,
    onCloseToLeft: noop,
    onNewTerminalTab: vi.fn(),
    onNewTerminalWithShell: vi.fn(),
    onNewBrowserTab: vi.fn(),
    onNewFileTab: vi.fn(),
    onOpenFileTab: vi.fn(),
    onNewSimulatorTab: vi.fn(),
    onSetCustomTitle: noop,
    onSetTabColor: noop,
    onTogglePaneExpand: noop
  }
  const view = render(
    <TooltipProvider>
      <DropdownMenu open>
        <DropdownMenuTrigger>New tab</DropdownMenuTrigger>
        <DropdownMenuContent>
          <TabBarStaticCreateMenu
            props={props}
            workspaceTabs={workspaceTabs}
            groupId="group"
            terminalOnly={false}
            mobileEmulatorEnabled
            managedBrowserCreationEnabled
            mobileEmulatorCreationEnabled
            workspaceHasSimulatorTab={false}
            showMobileEmulatorIntroCallout={false}
            windowsShellEntries={[
              { shell: 'powershell.exe', label: 'PowerShell' },
              { shell: 'cmd.exe', label: 'Command Prompt' }
            ]}
            defaultWindowsPowerShellImplementation="auto"
            pwshAvailable={false}
            queueNewActiveTerminalFocusAfterNewTabMenuClose={() => {}}
          />
        </DropdownMenuContent>
      </DropdownMenu>
    </TooltipProvider>
  )
  const ids = (): string[] =>
    [...view.baseElement.querySelectorAll('[data-create-row-item]')].map(
      (node) => node.getAttribute('data-create-row-item') ?? ''
    )
  const click = (id: string): void => {
    fireEvent.click(view.baseElement.querySelector(`[data-create-row-item="${id}"]`)!)
  }
  return { props, ids, click }
}

it('offers a teammate the owner’s tabs, with the default shell as Ctrl+T opens', () => {
  const owner = renderMenu('all')
  expect(owner.ids()).toEqual([
    'terminal',
    'terminal:cmd.exe',
    'browser',
    'markdown',
    'open-markdown',
    'mobile-emulator'
  ])
  owner.click('terminal')
  expect(owner.props.onNewTerminalWithShell).toHaveBeenCalledTimes(1)
  cleanup()

  const teammate = renderMenu('teammate')
  expect(teammate.ids()).toEqual([
    'terminal',
    'browser',
    'markdown',
    'open-markdown',
    'mobile-emulator'
  ])
  teammate.click('mobile-emulator')
  expect(teammate.props.onNewSimulatorTab).toHaveBeenCalledTimes(1)
  teammate.click('markdown')
  expect(teammate.props.onNewFileTab).toHaveBeenCalledTimes(1)
  teammate.click('open-markdown')
  expect(teammate.props.onOpenFileTab).toHaveBeenCalledTimes(1)
  teammate.click('terminal')
  expect(teammate.props.onNewTerminalTab).toHaveBeenCalledTimes(1)
  expect(teammate.props.onNewTerminalWithShell).not.toHaveBeenCalled()
})
