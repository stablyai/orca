/**
 * Whether Send gives focus to the draft when a failed send hands it back held. Only a keyboard press on a
 * focused Send claims it ('pressed'); that press disabling Send with focus still on it keeps the claim
 * ('disabled') across the browser moving focus to <body>; the hold then spends it. A mouse press, Send
 * losing focus before it disabled (a press refused without sending), or Send usable again, drops it.
 */
export type NativeChatSendFocusClaim = 'pressed' | 'disabled' | null

export type NativeChatSendFocusEvent =
  | { kind: 'press'; keyboard: boolean; focused: boolean }
  | { kind: 'blur' }
  | { kind: 'disabled'; disabled: boolean; focused: boolean }
  /** Send came back held; `focusLost` when focus is on <body>, nowhere, or Send itself. */
  | { kind: 'held'; hasDraft: boolean; focusLost: boolean }

export function nativeChatSendFocusStep(
  claim: NativeChatSendFocusClaim,
  event: NativeChatSendFocusEvent
): { claim: NativeChatSendFocusClaim; returnFocus: boolean } {
  switch (event.kind) {
    case 'press':
      return { claim: event.keyboard && event.focused ? 'pressed' : null, returnFocus: false }
    case 'blur':
      return { claim: claim === 'pressed' ? null : claim, returnFocus: false }
    case 'disabled':
      return {
        claim: event.disabled && event.focused && claim === 'pressed' ? 'disabled' : null,
        returnFocus: false
      }
    case 'held':
      return claim === 'disabled'
        ? { claim: null, returnFocus: event.hasDraft && event.focusLost }
        : { claim, returnFocus: false }
  }
}
