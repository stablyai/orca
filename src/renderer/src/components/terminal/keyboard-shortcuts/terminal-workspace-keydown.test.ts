// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { FLOATING_TERMINAL_WORKTREE_ID } from '../../../../../shared/workspace/identity/floating-workspace-id'
import { useAppStore } from '../../../store/index'
import type { TerminalActivationController } from '../tab-lifecycle/use-terminal-activation-actions'
import { handleTerminalWorkspaceKeyDown } from './terminal-workspace-keydown'
import { TOGGLE_FLOATING_TERMINAL_EVENT } from '@/components/floating-terminal/workspace/floating-workspace-open-intent'

const { dispatchWorkspaceTabCommand } = vi.hoisted(() => ({
  dispatchWorkspaceTabCommand: vi.fn(() => true)
}))
vi.mock('@/lib/workspace/tabs/workspace-tab-commands', () => ({ dispatchWorkspaceTabCommand }))

const MAIN_WORKTREE_ID = 'repo1::/path/main'

function shortcut(target: EventTarget, init: KeyboardEventInit): KeyboardEvent {
  const event = new KeyboardEvent('keydown', { ...init, bubbles: true, cancelable: true })
  Object.defineProperty(event, 'target', { configurable: true, value: target })
  return event
}

function reopenShortcut(target: EventTarget): KeyboardEvent {
  return shortcut(target, { key: 'T', code: 'KeyT', metaKey: true, shiftKey: true })
}

function controller(
  overrides: Partial<TerminalActivationController> = {}
): TerminalActivationController {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: these paths read only the active worktree id, shortcut policy and close handlers.
  return {
    activeWorktreeId: MAIN_WORKTREE_ID,
    terminalShortcutPolicy: 'orca-first',
    ...overrides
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

describe('workspace tab shortcuts under a modal dialog', () => {
  const initialFloatingState = {
    floatingWorkspaceEnabledForWindow: useAppStore.getState().floatingWorkspaceEnabledForWindow,
    floatingWorkspacePanelOpen: useAppStore.getState().floatingWorkspacePanelOpen
  }

  afterEach(() => {
    document.body.replaceChildren()
    dispatchWorkspaceTabCommand.mockClear()
    useAppStore.setState(initialFloatingState)
  })

  function appendModal(parent: HTMLElement, state = 'open'): HTMLElement {
    const backdrop = document.createElement('div')
    backdrop.setAttribute('data-slot', 'dialog-overlay')
    backdrop.setAttribute('data-state', state)
    const dialog = document.createElement('div')
    dialog.setAttribute('role', 'dialog')
    dialog.setAttribute('data-state', state)
    dialog.tabIndex = -1
    parent.append(backdrop, dialog)
    return dialog
  }

  // Native chat portals its overlays, like the image viewer, into a per-pane container.
  function openPortalContainerModal(): { container: HTMLElement; target: HTMLElement } {
    const container = document.createElement('div')
    container.setAttribute('data-activity-portal-container', '')
    document.body.append(container)
    return { container, target: appendModal(container) }
  }

  function workspaceTarget(): HTMLElement {
    const target = document.createElement('div')
    document.body.append(target)
    return target
  }

  function closeShortcut(target: EventTarget): KeyboardEvent {
    return shortcut(target, { key: 'w', code: 'KeyW', metaKey: true })
  }

  it('leaves every hidden tab alone while a portal-container modal covers the workspace', () => {
    const { target } = openPortalContainerModal()
    const handlers = {
      handleCloseAllFiles: vi.fn(),
      handleNewTab: vi.fn(),
      handleNewFile: vi.fn(async () => {}),
      handleNewBrowserTab: vi.fn()
    }
    const reopenClosedTab = vi.fn(() => false)
    const originalReopen = useAppStore.getState().reopenClosedTab
    useAppStore.setState({ reopenClosedTab })
    const events = [
      closeShortcut(target),
      shortcut(target, { key: 'w', code: 'KeyW', metaKey: true, altKey: true }),
      shortcut(target, { key: 't', code: 'KeyT', metaKey: true }),
      shortcut(target, { key: 'M', code: 'KeyM', metaKey: true, shiftKey: true }),
      shortcut(target, { key: 'B', code: 'KeyB', metaKey: true, shiftKey: true }),
      reopenShortcut(target),
      shortcut(target, { key: '}', code: 'BracketRight', metaKey: true, shiftKey: true }),
      shortcut(target, { key: 'PageDown', code: 'PageDown', ctrlKey: true })
    ]

    try {
      for (const event of events) {
        handleTerminalWorkspaceKeyDown(event, controller(handlers), 'darwin')
      }
    } finally {
      useAppStore.setState({ reopenClosedTab: originalReopen })
    }

    expect(dispatchWorkspaceTabCommand).not.toHaveBeenCalled()
    expect(reopenClosedTab).not.toHaveBeenCalled()
    for (const handler of Object.values(handlers)) {
      expect(handler).not.toHaveBeenCalled()
    }
    // Tab switches stay claimed so a terminal inside the modal never gets their bytes; the rest
    // reach the modal's own key handling.
    expect(events.filter((event) => event.defaultPrevented)).toEqual(events.slice(-2))
  })

  it('leaves the tab alone under a body-level dialog such as the editor image viewer', () => {
    const target = appendModal(document.body)

    handleTerminalWorkspaceKeyDown(
      shortcut(target, { key: 'w', code: 'KeyW', ctrlKey: true }),
      controller(),
      'win32'
    )

    expect(dispatchWorkspaceTabCommand).not.toHaveBeenCalled()
  })

  it('ignores a modal left open in a hidden pane', () => {
    const { container } = openPortalContainerModal()
    container.style.display = 'none'

    handleTerminalWorkspaceKeyDown(closeShortcut(workspaceTarget()), controller(), 'darwin')

    expect(dispatchWorkspaceTabCommand).toHaveBeenCalledOnce()
  })

  it('ignores a backdrop fading out after its dialog closed', () => {
    appendModal(document.body, 'closed')

    handleTerminalWorkspaceKeyDown(closeShortcut(workspaceTarget()), controller(), 'darwin')

    expect(dispatchWorkspaceTabCommand).toHaveBeenCalledOnce()
  })

  it('keeps an empty floating panel open under a modal', () => {
    useAppStore.setState({
      floatingWorkspaceEnabledForWindow: true,
      floatingWorkspacePanelOpen: true
    })
    const toggled = vi.fn()
    window.addEventListener(TOGGLE_FLOATING_TERMINAL_EVENT, toggled)
    try {
      const { target } = openPortalContainerModal()
      handleTerminalWorkspaceKeyDown(closeShortcut(target), controller(), 'darwin')
      expect(toggled).not.toHaveBeenCalled()

      document.body.replaceChildren()
      handleTerminalWorkspaceKeyDown(closeShortcut(workspaceTarget()), controller(), 'darwin')
      expect(toggled).toHaveBeenCalledOnce()
    } finally {
      window.removeEventListener(TOGGLE_FLOATING_TERMINAL_EVENT, toggled)
    }
  })
})

describe('AltGr brackets on Windows keyboards', () => {
  afterEach(() => {
    document.body.replaceChildren()
    dispatchWorkspaceTabCommand.mockClear()
  })

  function xtermTextarea(): HTMLElement {
    const target = document.createElement('textarea')
    target.className = 'xterm-helper-textarea'
    document.body.append(target)
    return target
  }

  function monacoTextarea(): HTMLElement {
    const root = document.createElement('div')
    root.className = 'monaco-editor'
    const target = document.createElement('textarea')
    root.append(target)
    document.body.append(root)
    return target
  }

  function chatComposer(): HTMLElement {
    const target = document.createElement('div')
    target.setAttribute('data-native-chat-prompt-editor', '')
    target.setAttribute('contenteditable', 'true')
    document.body.append(target)
    return target
  }

  // happy-dom answers getModifierState('AltGraph') with altKey, so pin the Chromium value.
  function ctrlAltKey(
    target: EventTarget,
    key: { key: string; code: string },
    altGraph: boolean
  ): KeyboardEvent {
    const event = shortcut(target, { ...key, ctrlKey: true, altKey: true })
    const nativeState = event.getModifierState.bind(event)
    event.getModifierState = (name) => (name === 'AltGraph' ? altGraph : nativeState(name))
    return event
  }

  const textTargets = { xtermTextarea, monacoTextarea, chatComposer }
  const altGrKeys = [
    { layout: 'es-ES AltGr++ types ]', key: ']', code: 'BracketRight' },
    { layout: 'it-IT AltGr+è types [', key: '[', code: 'BracketLeft' },
    { layout: 'de-CH AltGr+¨ types ]', key: ']', code: 'BracketRight' },
    { layout: 'fr-FR AltGr+= types }', key: '}', code: 'Equal' }
  ]

  describe.each(Object.entries(textTargets))('in the %s', (_name, makeTarget) => {
    it.each(altGrKeys)('types the character for $layout and keeps the tab', ({ key, code }) => {
      const event = ctrlAltKey(makeTarget(), { key, code }, true)

      handleTerminalWorkspaceKeyDown(event, controller(), 'win32')

      expect(event.defaultPrevented).toBe(false)
      expect(dispatchWorkspaceTabCommand).not.toHaveBeenCalled()
    })
  })

  it('still switches to the next same-type tab on a US Ctrl+Alt+] without AltGraph', () => {
    const event = ctrlAltKey(xtermTextarea(), { key: ']', code: 'BracketRight' }, false)

    handleTerminalWorkspaceKeyDown(event, controller(), 'win32')

    expect(event.defaultPrevented).toBe(true)
    expect(dispatchWorkspaceTabCommand).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'switch', direction: 1, scope: 'same-type' })
    )
  })
})
