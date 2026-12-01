import { expect, it } from 'vitest'
import {
  nativeChatSendFocusStep,
  type NativeChatSendFocusClaim,
  type NativeChatSendFocusEvent
} from './native-chat-send-focus-claim'

const keyboard: NativeChatSendFocusEvent = { kind: 'press', keyboard: true, focused: true }
const mouse: NativeChatSendFocusEvent = { kind: 'press', keyboard: false, focused: true }
const disables: NativeChatSendFocusEvent = { kind: 'disabled', disabled: true, focused: true }
const enables: NativeChatSendFocusEvent = { kind: 'disabled', disabled: false, focused: false }
const blur: NativeChatSendFocusEvent = { kind: 'blur' }
const heldBack: NativeChatSendFocusEvent = { kind: 'held', hasDraft: true, focusLost: true }

/** Runs `events` from no claim; true when the last one gives focus to the draft. */
function returnsFocus(events: NativeChatSendFocusEvent[]): boolean {
  let claim: NativeChatSendFocusClaim = null
  let returnFocus = false
  for (const event of events) {
    ;({ claim, returnFocus } = nativeChatSendFocusStep(claim, event))
  }
  return returnFocus
}

it.each<[string, NativeChatSendFocusEvent[], boolean]>([
  ['a keyboard Send that disables, then comes back held', [keyboard, disables, heldBack], true],
  ['a mouse Send', [mouse, disables, heldBack], false],
  ['a keyboard press refused, then a mouse Send', [keyboard, mouse, disables, heldBack], false],
  [
    'a keyboard press refused, focus moved away, then a Send',
    [keyboard, blur, disables, heldBack],
    false
  ],
  [
    'a keyboard Send that went through (Send usable again)',
    [keyboard, disables, enables, heldBack],
    false
  ],
  [
    'a keyboard press that disabled Send after focus left it',
    [keyboard, { kind: 'disabled', disabled: true, focused: false }, heldBack],
    false
  ],
  [
    'a keyboard Send whose disable then moved focus to <body>',
    [keyboard, disables, blur, heldBack],
    true
  ],
  [
    'a hold with no draft back (a host hold)',
    [keyboard, disables, { kind: 'held', hasDraft: false, focusLost: true }],
    false
  ],
  [
    'a hold after focus went elsewhere',
    [keyboard, disables, { kind: 'held', hasDraft: true, focusLost: false }],
    false
  ],
  ['a second hold after the first spent the claim', [keyboard, disables, heldBack, heldBack], false]
])('%s: returns focus to the draft = %s', (_, events, expected) => {
  expect(returnsFocus(events)).toBe(expected)
})
