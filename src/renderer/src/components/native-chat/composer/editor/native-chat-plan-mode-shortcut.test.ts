// @vitest-environment happy-dom
import { expect, it } from 'vitest'
import { isNativeChatPlanModeShortcutTarget } from './native-chat-plan-mode-shortcut'

it('accepts the editor and its inline file reference, not external composer controls', () => {
  const wrapper = document.createElement('div')
  wrapper.innerHTML =
    '<div data-native-chat-prompt-editor="true"><button>File reference</button></div><button>Outside editor</button>'
  const editor = wrapper.firstElementChild
  const file = editor?.firstElementChild
  const outside = wrapper.lastElementChild
  expect(isNativeChatPlanModeShortcutTarget(editor)).toBe(true)
  expect(isNativeChatPlanModeShortcutTarget(file ?? null)).toBe(true)
  expect(isNativeChatPlanModeShortcutTarget(outside)).toBe(false)
  expect(isNativeChatPlanModeShortcutTarget(null)).toBe(false)
  const icon = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
  file?.appendChild(icon)
  expect(isNativeChatPlanModeShortcutTarget(icon)).toBe(true)
  outside?.appendChild(icon)
  expect(isNativeChatPlanModeShortcutTarget(icon)).toBe(false)
})
