import { expect, it } from 'vitest'
import { nativeChatHandOffButtonState } from './native-chat-handoff-button-state'

it('shows the handoff action only when available and disables it while preparing', () => {
  expect(nativeChatHandOffButtonState(undefined)).toBeNull()
  expect(nativeChatHandOffButtonState({ available: false, preparing: false })).toBeNull()
  expect(nativeChatHandOffButtonState({ available: true, preparing: false })).toEqual({
    disabled: false
  })
  expect(nativeChatHandOffButtonState({ available: true, preparing: true })).toEqual({
    disabled: true
  })
})
