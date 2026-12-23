import { expect, it } from 'vitest'
import { createGlobalSettingsFixture } from '../../../../../../shared/settings/global-settings-test-fixture'
import {
  chatWebClickBehavior,
  nativeChatPlainLinkClickBehavior
} from './native-chat-link-click-behavior'

it('opens in-app web links directly without changing file actions', () => {
  const settings = createGlobalSettingsFixture({
    openLinksInApp: true,
    terminalLinkClickBehavior: 'actions'
  })
  expect(chatWebClickBehavior(settings)).toBe('open')
  expect(nativeChatPlainLinkClickBehavior(settings)).toBe('actions')
})

it('limits the separate web action preference to in-app browsing', () => {
  const settings = createGlobalSettingsFixture({
    openLinksInApp: true,
    showChatWebLinkActions: true,
    terminalLinkClickBehavior: 'none'
  })
  expect(chatWebClickBehavior(settings)).toBe('actions')
  expect(chatWebClickBehavior({ ...settings, openLinksInApp: false })).toBe('none')
})
