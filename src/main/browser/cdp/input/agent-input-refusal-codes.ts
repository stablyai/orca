// The CDP proxy relays only an error's message, so helper replies are matched back to these codes.
export const FOCUS_GUARD_UNAVAILABLE_CODE = 'browser_focus_guard_unavailable'
export const FOCUS_GUARD_UNAVAILABLE_LEAD = "Orca could not protect the user's keyboard focus"
export const USER_COMPOSING_CODE = 'browser_user_composing'
export const USER_COMPOSING_LEAD = 'The user is typing with an input method in Orca'

/** Recovers a focus-guard refusal's code from a helper error such as "CDP error (Input.dispatchMouseEvent): …". */
export function agentInputRefusalCode(message: string): string | null {
  if (message.includes(USER_COMPOSING_LEAD)) {
    return USER_COMPOSING_CODE
  }
  if (message.includes(FOCUS_GUARD_UNAVAILABLE_LEAD)) {
    return FOCUS_GUARD_UNAVAILABLE_CODE
  }
  return null
}
