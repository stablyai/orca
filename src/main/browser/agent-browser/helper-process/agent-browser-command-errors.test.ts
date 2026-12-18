import { describe, expect, it } from 'vitest'
import {
  focusGuardUnavailableError,
  userComposingError
} from '../../cdp/input/agent-input-focus-guard'
import { classifyErrorCode } from './agent-browser-command-errors'

describe('classifyErrorCode', () => {
  it('keeps the focus guard code after the CDP proxy reduces a refusal to its message', () => {
    const refusals = [
      userComposingError(),
      focusGuardUnavailableError('no_pane_answer', 2000),
      focusGuardUnavailableError('missing_page')
    ]
    for (const refusal of refusals) {
      for (const method of ['Input.dispatchMouseEvent', 'Input.dispatchKeyEvent']) {
        expect(classifyErrorCode(`CDP error (${method}): ${refusal.message}`)).toBe(refusal.code)
      }
    }
    expect(refusals.map((refusal) => refusal.code)).toEqual([
      'browser_user_composing',
      'browser_focus_guard_unavailable',
      'browser_focus_guard_unavailable'
    ])
    expect(classifyErrorCode('CDP error (Input.dispatchMouseEvent): Target closed')).toBe(
      'browser_error'
    )
  })
})
