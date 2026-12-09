// @vitest-environment happy-dom
import { useState } from 'react'
import { act, cleanup, render } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { ConfirmationDialogProvider } from '@/components/dismiss/confirmation/confirmation-dialog'
import { TooltipProvider } from '@/components/ui/tooltip'
import { installAppKeyboardRouter } from '@/lib/keyboard/app-keyboard-router'
import { getShortcutPlatform } from '@/lib/keyboard/shortcut-platform'
import { TOGGLE_QUICK_COMMANDS_MENU_EVENT } from '@/lib/terminal/quick-commands/quick-commands-menu-events'
import { useAppStore } from '@/store/index'
import { getDefaultSettings } from '../../../../../shared/orca-profiles/constants'
import { TabBarQuickCommandsButton } from './TabBarQuickCommandsButton'

const REMOTE_REPO_ID = 'remote-repo-1'
const REMOTE_WORKTREE_ID = `${REMOTE_REPO_ID}::/srv/remote-repo`
const GROUP_ID = 'group-remote-empty'

function EmptyRemoteHostHarness({
  worktreeId = REMOTE_WORKTREE_ID,
  initialOverflowOpen = false,
  singleSlotOverflow = false
}: {
  worktreeId?: string
  initialOverflowOpen?: boolean
  singleSlotOverflow?: boolean
}) {
  const [overflowOpen, setOverflowOpen] = useState(initialOverflowOpen)
  return (
    <TooltipProvider>
      <ConfirmationDialogProvider>
        <div data-overflow-open={String(overflowOpen)} />
        <button type="button" data-open-overflow="" onClick={() => setOverflowOpen(true)}>
          open
        </button>
        <TabBarQuickCommandsButton
          worktreeId={worktreeId}
          groupId={GROUP_ID}
          isFocused={true}
          overflowMenuOpen={overflowOpen}
          onOverflowMenuOpenChange={setOverflowOpen}
          singleSlotOverflow={singleSlotOverflow}
        />
      </ConfirmationDialogProvider>
    </TooltipProvider>
  )
}

describe('TabBarQuickCommandsButton empty remote shortcut', () => {
  const initialState = useAppStore.getState()

  beforeEach(() => {
    installAppKeyboardRouter(window)
    useAppStore.setState({
      activeView: 'terminal',
      repos: [
        {
          id: REMOTE_REPO_ID,
          path: '/srv/remote-repo',
          displayName: 'remote-repo',
          badgeColor: '#3b82f6',
          addedAt: 0,
          kind: 'git',
          connectionId: 'remote-1'
        }
      ],
      settings: {
        ...getDefaultSettings('/tmp'),
        terminalQuickCommands: []
      },
      keybindings: {
        'tab.openQuickCommandsMenu': ['Mod+Shift+P']
      }
    })
  })

  afterEach(() => {
    cleanup()
    useAppStore.setState(initialState, true)
  })

  it('routes the quick commands shortcut and menu toggle to the overflow menu when a remote workspace has no commands', () => {
    const { container } = render(<EmptyRemoteHostHarness />)
    expect(container.querySelector('[data-quick-commands-trigger]')).toBeNull()
    const indicator = container.querySelector('[data-overflow-open]')
    expect(indicator?.getAttribute('data-overflow-open')).toBe('false')

    // App-menu toggle event opens and closes the overflow menu.
    act(() => {
      window.dispatchEvent(new CustomEvent(TOGGLE_QUICK_COMMANDS_MENU_EVENT))
    })
    expect(indicator?.getAttribute('data-overflow-open')).toBe('true')

    act(() => {
      window.dispatchEvent(new CustomEvent(TOGGLE_QUICK_COMMANDS_MENU_EVENT))
    })
    expect(indicator?.getAttribute('data-overflow-open')).toBe('false')

    // Keyboard shortcut also opens the overflow menu in the empty remote state.
    const isMac = getShortcutPlatform() === 'darwin'
    act(() => {
      window.dispatchEvent(
        new KeyboardEvent('keydown', {
          key: 'p',
          code: 'KeyP',
          metaKey: isMac,
          ctrlKey: !isMac,
          shiftKey: true,
          bubbles: true,
          cancelable: true
        })
      )
    })
    expect(indicator?.getAttribute('data-overflow-open')).toBe('true')
  })

  it('does not auto-close the overflow menu when commands exist', () => {
    useAppStore.setState({
      settings: {
        ...getDefaultSettings('/tmp'),
        terminalQuickCommands: [
          {
            id: 'cmd-1',
            label: 'Dev',
            command: 'pnpm dev',
            appendEnter: true,
            scope: { type: 'global' }
          }
        ]
      }
    })
    const { container } = render(<EmptyRemoteHostHarness />)
    expect(container.querySelector('[data-quick-commands-trigger]')).not.toBeNull()
    const openButton = container.querySelector<HTMLButtonElement>('[data-open-overflow]')
    act(() => {
      openButton?.click()
    })
    expect(
      container.querySelector('[data-overflow-open]')?.getAttribute('data-overflow-open')
    ).toBe('true')
  })

  it('does not auto-close the overflow menu in a split group without a repo', () => {
    const { container } = render(<EmptyRemoteHostHarness worktreeId="folder::/tmp/no-repo" />)
    expect(container.querySelector('[data-quick-commands-trigger]')).toBeNull()
    const openButton = container.querySelector<HTMLButtonElement>('[data-open-overflow]')
    act(() => {
      openButton?.click()
    })
    expect(
      container.querySelector('[data-overflow-open]')?.getAttribute('data-overflow-open')
    ).toBe('true')
  })

  it('closes the single-pane overflow menu when a command arrives while it is open', () => {
    const { container } = render(<EmptyRemoteHostHarness singleSlotOverflow={true} />)
    const openButton = container.querySelector<HTMLButtonElement>('[data-open-overflow]')
    act(() => {
      openButton?.click()
    })
    expect(
      container.querySelector('[data-overflow-open]')?.getAttribute('data-overflow-open')
    ).toBe('true')

    act(() => {
      useAppStore.setState({
        settings: {
          ...getDefaultSettings('/tmp'),
          terminalQuickCommands: [
            {
              id: 'cmd-arrived',
              label: 'Arrived',
              command: 'pnpm dev',
              appendEnter: true,
              scope: { type: 'global' }
            }
          ]
        }
      })
    })
    expect(container.querySelector('[data-quick-commands-trigger]')).not.toBeNull()
    expect(
      container.querySelector('[data-overflow-open]')?.getAttribute('data-overflow-open')
    ).toBe('false')
  })
})
