// @vitest-environment happy-dom

import { expect, it } from 'vitest'
import { keybindingMatchesInput } from '../../../../shared/keybindings/matching'
import { shortcutDispatchInputFromKeyDown } from './shortcut-dispatch-input'

function koreanCtrlM(keyCode: number): KeyboardEvent {
  const event = new KeyboardEvent('keydown', { key: 'ㅡ', code: 'KeyM', ctrlKey: true })
  Object.defineProperty(event, 'keyCode', { value: keyCode })
  return event
}

it('keeps IME-owned macOS Ctrl+letter keydowns from matching by physical key', () => {
  expect(
    keybindingMatchesInput('Ctrl+M', shortcutDispatchInputFromKeyDown(koreanCtrlM(77)), 'darwin')
  ).toBe(true)
  expect(
    keybindingMatchesInput('Ctrl+M', shortcutDispatchInputFromKeyDown(koreanCtrlM(229)), 'darwin')
  ).toBe(false)
})
