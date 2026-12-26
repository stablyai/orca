import { describe, expect, it } from 'vitest'
import { KITTY_REPORT_EVENT_TYPES } from '../../../../../../shared/terminal/protocol/input-modes/terminal-kitty-keyboard-flags'
import { createTerminalKittyOrphanKeyupGuard } from './terminal-kitty-orphan-keyup-guard'

const key = (type: 'keydown' | 'keyup', code: string) => ({ type, code, key: code, keyCode: 0 })

describe('terminal kitty orphan keyup guard', () => {
  it('forwards the release of a press xterm encoded even when the pane bypassed the keyup', () => {
    const guard = createTerminalKittyOrphanKeyupGuard()
    expect(guard.filter(key('keydown', 'Home'), true, KITTY_REPORT_EVENT_TYPES)).toBe(true)
    expect(guard.filter(key('keyup', 'Home'), false, KITTY_REPORT_EVENT_TYPES)).toBe(true)
    expect(guard.filter(key('keyup', 'Home'), false, KITTY_REPORT_EVENT_TYPES)).toBe(false)
  })

  it('does not emit a release for a press the pane bypassed', () => {
    const guard = createTerminalKittyOrphanKeyupGuard()
    expect(guard.filter(key('keydown', 'End'), false, KITTY_REPORT_EVENT_TYPES)).toBe(false)
    expect(guard.filter(key('keyup', 'End'), false, KITTY_REPORT_EVENT_TYPES)).toBe(false)
  })
})
