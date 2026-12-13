import { expect, it } from 'vitest'
import { antigravityAuthSwitchAsksFirst } from './antigravity-chat-auth-choices'

it('never moves chats to pay-per-use billing without asking, even with no chat to restart', () => {
  const idle = { liveChats: 0 }
  expect(antigravityAuthSwitchAsksFirst('gemini-api-key', idle)).toBe(true)
  expect(antigravityAuthSwitchAsksFirst('agent-platform', idle)).toBe(true)
  expect(antigravityAuthSwitchAsksFirst('oauth-personal', idle)).toBe(false)
})
