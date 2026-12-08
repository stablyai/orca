import { expect, it } from 'vitest'
import { i18n, translate } from '@/i18n/i18n'
import { nativeChatSwitchNoticeText } from './native-chat-switch-notice-text'

it.each([
  ['next {{to}}', 'next b@example.com'],
  ['{{to}}'.repeat(1_000), 'b@example.com'.repeat(1_000)],
  // i18next would leave the last placeholder raw.
  ['{{to}}'.repeat(1_001), 'usual the previous account b@example.com'],
  ['next {{{to}}}', 'usual the previous account b@example.com'],
  ['next {{to}} {{defaultValue}}', 'usual the previous account b@example.com'],
  ['next {{to}} $t(x)', 'usual the previous account b@example.com'],
  ['next', 'usual the previous account b@example.com'],
  [undefined, 'usual the previous account b@example.com']
])(
  'uses a language’s unnamed-account sentence only if it fills in whole: %.30s',
  async (value, text) => {
    const notices = {
      accountSwitch: 'usual {{from}} {{to}}',
      accountSwitchFromUnknown: value
    }
    i18n.removeResourceBundle('xx', 'translation')
    i18n.addResourceBundle('xx', 'translation', { components: { 'native-chat': { notices } } })
    await i18n.changeLanguage('xx')

    expect(
      nativeChatSwitchNoticeText(
        {
          kind: 'account-switch',
          from: 'the previous account',
          to: 'b@example.com',
          fromUnknown: true
        },
        translate
      )
    ).toBe(text)
  }
)
