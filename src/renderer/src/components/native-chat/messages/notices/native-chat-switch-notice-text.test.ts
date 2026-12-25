import { afterAll, expect, it } from 'vitest'
import { i18n, translate } from '@/i18n/i18n'
import { nativeChatSwitchNoticeText } from './native-chat-switch-notice-text'

const USUAL = 'usual the previous account b@example.com'

afterAll(async () => {
  await i18n.changeLanguage('en')
  i18n.removeResourceBundle('xx', 'translation')
})

it.each([
  ['a sentence', 'next {{to}}', 'next b@example.com'],
  ['1,000 placeholders', '{{to}}'.repeat(1_000), 'b@example.com'.repeat(1_000)],
  // i18next would leave the last placeholder raw.
  ['1,001 placeholders', '{{to}}'.repeat(1_001), USUAL],
  ['overlapping braces', 'next {{{to}}}', USUAL],
  ['another placeholder', 'next {{to}} {{defaultValue}}', USUAL],
  ['a nested key', 'next {{to}} $t(x)', USUAL],
  ['no placeholder', 'next', USUAL],
  ['no sentence', undefined, USUAL]
])(
  'uses a language’s unnamed-account sentence only if it fills in whole: %s',
  async (_, value, text) => {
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
