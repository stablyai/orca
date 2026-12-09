// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { FLOATING_TERMINAL_WORKTREE_ID } from '../../../../../shared/workspace/identity/floating-workspace-id'
import type * as WorkspaceTabCommands from '@/lib/workspace/tabs/workspace-tab-commands'
import { useAppStore } from '../../../store/index'
import type { TerminalActivationController } from '../tab-lifecycle/use-terminal-activation-actions'
import { handleTerminalWorkspaceKeyDown } from './terminal-workspace-keydown'

const dispatchWorkspaceTabCommand = vi.hoisted(() => vi.fn(() => true))
vi.mock('@/lib/workspace/tabs/workspace-tab-commands', async (importOriginal) => ({
  ...(await importOriginal<typeof WorkspaceTabCommands>()),
  dispatchWorkspaceTabCommand
}))

const MAIN_WORKTREE_ID = 'repo1::/path/main'

function closeShortcut(target: EventTarget): KeyboardEvent {
  const event = new KeyboardEvent('keydown', {
    key: 'w',
    code: 'KeyW',
    ctrlKey: true,
    bubbles: true,
    cancelable: true
  })
  Object.defineProperty(event, 'target', { configurable: true, value: target })
  return event
}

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

describe('tab.close workspace target', () => {
  afterEach(() => {
    document.body.replaceChildren()
  })

  it('closes the active tab when the chord targets the workspace', () => {
    const target = document.createElement('div')
    document.body.append(target)

    const event = closeShortcut(target)
    handleTerminalWorkspaceKeyDown(event, controller(), 'win32')

    expect(event.defaultPrevented).toBe(true)
  })

  it('leaves the tab behind open while a dialog is open', () => {
    const dialog = document.createElement('div')
    dialog.setAttribute('role', 'dialog')
    dialog.setAttribute('data-state', 'open')
    const target = document.createElement('div')
    dialog.append(target)
    document.body.append(dialog)

    // Focus may not have moved into the dialog yet; the chord still belongs to it.
    const event = closeShortcut(document.body)
    handleTerminalWorkspaceKeyDown(event, controller(), 'win32')

    expect(event.defaultPrevented).toBe(false)
  })

  it('also yields to a custom dialog that carries no data-state', () => {
    const dialog = document.createElement('div')
    dialog.setAttribute('role', 'dialog')
    document.body.append(dialog)

    const event = closeShortcut(document.body)
    handleTerminalWorkspaceKeyDown(event, controller(), 'win32')

    expect(event.defaultPrevented).toBe(false)
  })

  it('closes the tab while the mounted dialog is already closed', () => {
    const dialog = document.createElement('div')
    dialog.setAttribute('role', 'dialog')
    dialog.setAttribute('data-state', 'closed')
    document.body.append(dialog)

    const event = closeShortcut(document.body)
    handleTerminalWorkspaceKeyDown(event, controller(), 'win32')

    expect(event.defaultPrevented).toBe(true)
  })
})
