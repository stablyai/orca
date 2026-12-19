import { createInstance } from 'i18next'
import { expect, it } from 'vitest'
import { browserExtensionFailureMessage } from './browser-extension-failure-message'

it('words an unreadable install list in the UI language without the English error or diagnostics', async () => {
  const i18n = createInstance()
  await i18n.init({
    lng: 'zh',
    resources: {
      zh: {
        translation: {
          'settings.browser.extensions.failure.installListUnreadable': '无法读取扩展列表。请重试。'
        }
      }
    },
    keySeparator: false
  })
  const message = browserExtensionFailureMessage(
    (key, fallback) => i18n.t(key, { defaultValue: fallback }),
    {
      error:
        'The installed browser extension list could not be read; refusing to overwrite it. Restart Orca and try again. EACCES /private/installed.json',
      failure: { reason: 'install-list-unreadable' }
    }
  )
  expect(message).toBe('无法读取扩展列表。请重试。')
})
