import { describe, expect, it } from 'vitest'
import {
  resolveTerminalShortcutAction,
  type TerminalShortcutEvent
} from './terminal-shortcut-policy'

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

    // Active IME composition keeps ownership of Home/End navigation inside preedit.
    expect(resolveTerminalShortcutAction(keyEvent('Home', { isComposing: true }), true)).toBeNull()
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
