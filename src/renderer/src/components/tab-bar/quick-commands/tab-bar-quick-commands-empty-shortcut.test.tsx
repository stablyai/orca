// @vitest-environment happy-dom
import { useState } from 'react'
import { act, cleanup, render } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { ConfirmationDialogProvider } from '@/components/dismiss/confirmation/confirmation-dialog'
import { installAppKeyboardRouter } from '@/lib/keyboard/app-keyboard-router'
import { getShortcutPlatform } from '@/lib/keyboard/shortcut-platform'
import { TOGGLE_QUICK_COMMANDS_MENU_EVENT } from '@/lib/terminal/quick-commands/quick-commands-menu-events'
import { useAppStore } from '@/store/index'
import { getDefaultSettings } from '../../../../../shared/orca-profiles/constants'
import { TabBarQuickCommandsButton } from './TabBarQuickCommandsButton'

const REMOTE_REPO_ID = 'remote-repo-1'
const REMOTE_WORKTREE_ID = `${REMOTE_REPO_ID}::/srv/remote-repo`
const GROUP_ID = 'group-remote-empty'

function EmptyRemoteHostHarness() {
  const [overflowOpen, setOverflowOpen] = useState(false)
  return (
    <ConfirmationDialogProvider>
      <div data-overflow-open={String(overflowOpen)} />
      <TabBarQuickCommandsButton
        worktreeId={REMOTE_WORKTREE_ID}
        groupId={GROUP_ID}
        isFocused={true}
        overflowMenuOpen={overflowOpen}
        onOverflowMenuOpenChange={setOverflowOpen}
      />
    </ConfirmationDialogProvider>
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
})
