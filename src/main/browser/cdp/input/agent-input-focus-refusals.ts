// The helper relays CDP messages without error codes. Keep the sender and parser in sync.
export const USER_COMPOSING = {
  code: 'browser_user_composing',
  message:
    'The user is typing with an input method in Orca, so the input was not sent to keep their unfinished text. Retry in a moment.'
} as const

export const FOCUS_GUARD_UNAVAILABLE = {
  code: 'browser_focus_guard_unavailable',
  message:
    "Orca could not protect the user's keyboard focus for this page, so the input was not sent. Retry, or show the page first."
} as const
