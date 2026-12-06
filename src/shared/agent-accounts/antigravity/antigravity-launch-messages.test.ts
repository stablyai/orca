import { readFileSync } from 'node:fs'
import { expect, it } from 'vitest'
import { readAgentAccountSwitchFrame } from '../../native-chat/transcript/notices/agent-account-switch-notice'
import { ANTIGRAVITY_NATIVE_ACCOUNT_CHANGED } from './antigravity-launch-messages'

it('keeps the account-change lookup compatible with persisted English chat notices', () => {
  const head =
    '{"to":"Selected account","reason":"The native Antigravity account changed. Select the account again in Accounts before launching agy."}'
  const notice = readAgentAccountSwitchFrame({
    provider: 'orca',
    kind: 'notice:account-switch',
    payload: { head, byteLength: head.length, digest: 'fixture', truncated: false }
  })
  expect(notice).toEqual({ to: 'Selected account', reason: ANTIGRAVITY_NATIVE_ACCOUNT_CHANGED })

  for (const file of ['locales/en.json', 'en-runtime-required.json']) {
    const desktop = JSON.parse(readFileSync(`src/renderer/src/i18n/${file}`, 'utf8'))
    const mobile = JSON.parse(readFileSync(`mobile/src/i18n/${file}`, 'utf8'))
    expect(desktop.components['native-chat'].notices.antigravityNativeAccountChanged).toBe(
      ANTIGRAVITY_NATIVE_ACCOUNT_CHANGED
    )
    expect(mobile.chat.notice.antigravityNativeAccountChanged).toBe(ANTIGRAVITY_NATIVE_ACCOUNT_CHANGED)
  }
})
