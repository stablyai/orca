import { describe, expect, it } from 'vitest'
import { nativeChatPermissionModeDescription } from './native-chat-permission-mode-labels'

describe('nativeChatPermissionModeDescription', () => {
  it('describes Command Code Approve for me as policy-limited rather than reviewed', () => {
    expect(nativeChatPermissionModeDescription('auto', 'command-code')).toBe(
      'Runs only what its policy already allows; denies the rest'
    )
  })
})
