// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from 'vitest'
import { FLOATING_TERMINAL_WORKTREE_ID } from '../../../../../shared/workspace/identity/floating-workspace-id'
import { useAppStore } from '../../../store/index'
import type { TerminalActivationController } from '../tab-lifecycle/use-terminal-activation-actions'
import { handleTerminalWorkspaceKeyDown } from './terminal-workspace-keydown'

const MAIN_WORKTREE_ID = 'repo1::/path/main'

function reopenShortcut(target: EventTarget): KeyboardEvent {
  const event = new KeyboardEvent('keydown', {
    key: 'T',
    code: 'KeyT',
    metaKey: true,
    shiftKey: true,
    bubbles: true,
    cancelable: true
  })
  Object.defineProperty(event, 'target', { configurable: true, value: target })
  return event
}

function controller(): TerminalActivationController {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: reopen reads only the active worktree id and shortcut policy.
  return {
    activeWorktreeId: MAIN_WORKTREE_ID,
    terminalShortcutPolicy: 'orca-first'
  } as TerminalActivationController
}

describe('tab.reopenClosed workspace target', () => {
  const originalReopen = useAppStore.getState().reopenClosedTab
  let reopened: string[] = []

  afterEach(() => {
    document.body.replaceChildren()
    useAppStore.setState({ reopenClosedTab: originalReopen })
  })

  function installSpy(): void {
    reopened = []
    useAppStore.setState({
      reopenClosedTab: (worktreeId: string) => {
        reopened.push(worktreeId)
        return false
      }
    })
  }

  it('reopens the floating workspace stack when that panel is the key target', () => {
    installSpy()
    const panel = document.createElement('div')
    panel.setAttribute('data-floating-terminal-panel', '')
    const target = document.createElement('div')
    panel.append(target)
    document.body.append(panel)

    handleTerminalWorkspaceKeyDown(reopenShortcut(target), controller(), 'darwin')

    expect(reopened).toEqual([FLOATING_TERMINAL_WORKTREE_ID])
  })

  it('reopens the active workspace when the key target is outside the floating panel', () => {
    installSpy()
    const target = document.createElement('div')
    document.body.append(target)

    handleTerminalWorkspaceKeyDown(reopenShortcut(target), controller(), 'darwin')

    expect(reopened).toEqual([MAIN_WORKTREE_ID])
  })
})
