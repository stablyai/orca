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

function renderMenu(workspaceTabs?: BotHomeOffers['workspaceTabs']) {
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
            {...(workspaceTabs ? { workspaceTabs } : {})}
            groupId="group"
            terminalOnly={false}
            mobileEmulatorEnabled
            managedBrowserCreationEnabled
            mobileEmulatorCreationEnabled
            workspaceHasSimulatorTab={false}
            showMobileEmulatorIntroCallout={false}
            windowsShellEntries={undefined}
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

it('keeps the owner’s + menu exactly as it was', () => {
  const before = renderMenu().ids()
  cleanup()
  expect(before).toEqual(['terminal', 'browser', 'markdown', 'open-markdown', 'mobile-emulator'])
  expect(renderMenu('all').ids()).toEqual(before)
})

it('offers a teammate the terminal and browser, run by the same handlers as the owner’s', () => {
  const menu = renderMenu('terminal-and-browser')
  expect(menu.ids()).toEqual(['terminal', 'browser'])
  menu.click('terminal')
  expect(menu.props.onNewTerminalTab).toHaveBeenCalledTimes(1)
  menu.click('browser')
  expect(menu.props.onNewBrowserTab).toHaveBeenCalledTimes(1)
})
