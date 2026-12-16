import { expect, it } from 'vitest'
import { keybindingMatchesInput } from '../../../../shared/keybindings/matching'
import { shortcutDispatchInputFromKeyDown } from './shortcut-dispatch-input'

function koreanCtrlM(keyCode: number): KeyboardEvent {
  return {
    key: 'ㅡ',
    code: 'KeyM',
    ctrlKey: true,
    altKey: false,
    metaKey: false,
    shiftKey: false,
    isComposing: false,
    keyCode,
    target: null,
    defaultPrevented: false,
    getModifierState: () => false,
    preventDefault: () => {}
  } as unknown as KeyboardEvent
}

it('keeps IME-owned macOS Ctrl+letter keydowns from matching by physical key', () => {
  expect(
    keybindingMatchesInput('Ctrl+M', shortcutDispatchInputFromKeyDown(koreanCtrlM(77)), 'darwin')
  ).toBe(true)
  expect(
    keybindingMatchesInput('Ctrl+M', shortcutDispatchInputFromKeyDown(koreanCtrlM(229)), 'darwin')
  ).toBe(false)
})
