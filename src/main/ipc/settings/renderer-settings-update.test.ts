import { expect, it } from 'vitest'
import { sanitizeRendererSettingsUpdate } from './renderer-settings-update'

it('allows naming edits without accepting renderer-supplied host agreements', () => {
  expect(
    sanitizeRendererSettingsUpdate({
      antigravityChatNaming: true,
      remoteHostChatNamingPushState: { host: { snapshot: false, pairingRevision: 42 } }
    })
  ).toEqual({ antigravityChatNaming: true })
})
