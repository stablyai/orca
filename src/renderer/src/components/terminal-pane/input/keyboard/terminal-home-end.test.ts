import { describe, expect, it } from 'vitest'
import {
  resolveTerminalShortcutAction,
  type TerminalShortcutEvent
} from './terminal-shortcut-policy'
import { resolvePreviewShortcutAction } from '@/components/standalone-terminal/input/preview-terminal-shortcuts'
import { resolveKnownTerminalInputHostPlatform } from '../terminal-input-host-platform'

function keyEvent(
  key: 'Home' | 'End',
  overrides: Partial<TerminalShortcutEvent> = {}
): TerminalShortcutEvent {
  return {
    key,
    code: key,
    metaKey: false,
    ctrlKey: false,
    altKey: false,
    shiftKey: false,
    ...overrides
  }
}

describe('resolveTerminalShortcutAction Home/End codec', () => {
  it('encodes bare Home/End as SS3 on macOS hosts and defers for Kitty, non-Darwin hosts, and IME composition', () => {
    expect(resolveTerminalShortcutAction(keyEvent('Home'), true)).toEqual({
      type: 'sendInput',
      data: '\x1bOH'
    })
    expect(resolveTerminalShortcutAction(keyEvent('End'), true)).toEqual({
      type: 'sendInput',
      data: '\x1bOF'
    })

    // Non-macOS client connected to a remote macOS host still encodes for the PTY host.
    expect(
      resolveTerminalShortcutAction(
        keyEvent('Home'),
        false,
        'false',
        0,
        false,
        undefined,
        () => false,
        () => 0,
        undefined,
        undefined,
        () => false,
        'orca-first',
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        () => true
      )
    ).toEqual({ type: 'sendInput', data: '\x1bOH' })

    // macOS client connected to a remote Linux host keeps xterm's standard CSI encoding.
    expect(
      resolveTerminalShortcutAction(
        keyEvent('Home'),
        true,
        'false',
        0,
        false,
        undefined,
        () => false,
        () => 0,
        undefined,
        undefined,
        () => false,
        'orca-first',
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        () => false
      )
    ).toBeNull()

    // Kitty keyboard protocol keeps xterm's CSI H/F encoding (including release events and numpad codes).
    expect(
      resolveTerminalShortcutAction(
        keyEvent('Home'),
        true,
        'false',
        0,
        false,
        undefined,
        () => false,
        () => 1
      )
    ).toBeNull()

    // Active IME composition or IME Process keyCode 229 keeps ownership of Home/End navigation.
    expect(resolveTerminalShortcutAction(keyEvent('Home', { isComposing: true }), true)).toBeNull()
    expect(resolveTerminalShortcutAction(keyEvent('Home', { keyCode: 229 }), true)).toBeNull()
  })

  it('preserves terminal.search precedence over the tab.close alias', () => {
    expect(
      resolveTerminalShortcutAction(
        {
          key: 'w',
          code: 'KeyW',
          metaKey: true,
          ctrlKey: false,
          altKey: false,
          shiftKey: false
        },
        true,
        'false',
        0,
        false,
        { 'terminal.closePane': [], 'terminal.search': ['Mod+W'] }
      )
    ).toEqual({ type: 'toggleSearch' })
  })

  it('requires positive darwin target-host evidence for standalone preview and remote runtime SS3 Home/End', () => {
    const basePreviewContext = {
      clientPlatform: 'darwin' as const,
      macOptionAsAlt: 'false' as const,
      optionKeyLocations: 0 as const,
      keybindings: undefined,
      getKittyKeyboardFlags: () => 0,
      isAlternateScreen: () => false,
      terminalShortcutPolicy: 'orca-first' as const
    }
    const home = keyEvent('Home')

    // Plain SSH supplies terminalInput: null; never infer darwin SS3 from the macOS client.
    expect(
      resolvePreviewShortcutAction(home, { ...basePreviewContext, terminalInput: null })
    ).toBeNull()
    // Unverified remote runtime carries knownHostPlatform: null even when hostPlatform fell back to darwin.
    expect(
      resolvePreviewShortcutAction(home, {
        ...basePreviewContext,
        terminalInput: {
          hostPlatform: 'darwin',
          knownHostPlatform: null,
          localWindowsConpty: false,
          windowsShiftEnterEncoding: 'alt-enter',
          ctrlEnterCsiU: false,
          kittyKeyboardAdvertised: true
        }
      })
    ).toBeNull()
    expect(
      resolvePreviewShortcutAction(home, {
        ...basePreviewContext,
        terminalInput: null,
        knownHostPlatform: 'darwin'
      })
    ).toEqual({ type: 'sendInput', data: '\x1bOH' })

    // Remote runtime without a verified hostPlatform returns null instead of falling back to clientPlatform.
    expect(
      resolveKnownTerminalInputHostPlatform({
        clientPlatform: 'darwin',
        state: {
          repos: [],
          worktreesByRepo: {},
          detectedWorktreesByRepo: {},
          folderWorkspaces: [],
          projectGroups: [],
          settings: null,
          sshConnectionStates: new Map(),
          sshStateByEnvironment: new Map(),
          restoredRuntimeHostIdByWorkspaceSessionKey: {}
        },
        statuses: new Map(),
        worktreeId: 'wt-1',
        transport: {
          getConnectionId: () => null,
          getRuntimeEnvironmentId: () => 'env-unverified'
        }
      })
    ).toBeNull()
  })

  it('maps Cmd+Home/End on macOS and Shift+Home/End in normal non-ConPTY buffers to viewport scrolling', () => {
    expect(resolveTerminalShortcutAction(keyEvent('Home', { metaKey: true }), true)).toEqual({
      type: 'scrollViewport',
      position: 'top'
    })
    expect(resolveTerminalShortcutAction(keyEvent('End', { metaKey: true }), true)).toEqual({
      type: 'scrollViewport',
      position: 'bottom'
    })

    // Shift+Home/End scrolls normal buffers on macOS and Linux (including Kitty-protocol normal-buffer agents).
    expect(
      resolveTerminalShortcutAction(
        keyEvent('Home', { shiftKey: true }),
        true,
        'false',
        0,
        false,
        undefined,
        () => false,
        () => 1,
        undefined,
        undefined,
        () => false,
        'orca-first',
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        () => true,
        () => false
      )
    ).toEqual({ type: 'scrollViewport', position: 'top' })
    expect(
      resolveTerminalShortcutAction(
        keyEvent('End', { shiftKey: true }),
        false,
        'false',
        0,
        false,
        undefined,
        () => false,
        () => 0,
        undefined,
        undefined,
        () => false,
        'orca-first',
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        () => false,
        () => false
      )
    ).toEqual({ type: 'scrollViewport', position: 'bottom' })

    // Alternate screen (vim/nano/tmux) and local Windows ConPTY (PSReadLine selection) keep Shift+Home/End.
    expect(
      resolveTerminalShortcutAction(
        keyEvent('Home', { shiftKey: true }),
        true,
        'false',
        0,
        false,
        undefined,
        () => false,
        () => 0,
        undefined,
        undefined,
        () => false,
        'orca-first',
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        () => true,
        () => true
      )
    ).toBeNull()
    expect(
      resolveTerminalShortcutAction(
        keyEvent('Home', { shiftKey: true }),
        false,
        'false',
        0,
        true,
        undefined,
        () => true,
        () => 0,
        undefined,
        undefined,
        () => true,
        'orca-first',
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        () => false,
        () => false
      )
    ).toBeNull()
    expect(
      resolveTerminalShortcutAction(keyEvent('Home', { shiftKey: true, isComposing: true }), true)
    ).toBeNull()
  })
})
