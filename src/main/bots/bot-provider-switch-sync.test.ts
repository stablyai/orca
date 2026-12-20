import { expect, it } from 'vitest'
import { makeTestBot } from '../../shared/bots/bot.test-fixture'
import type { Bot } from '../../shared/bot-types'
import { agentSessionRecordFixture } from '../native-chat/testing/agent-session-record-test-fixture'
import { createConfiguredPermissionMode } from './bot-provider-switch-sync'

const record = agentSessionRecordFixture({ sessionId: 'session-1', provider: 'pi' })

function configured(bot: Bot | null, settingsMode: 'ask' | 'full-access') {
  return createConfiguredPermissionMode({
    botOfRecord: () => bot,
    getSettings: () => ({ agentPermissionDefault: settingsMode })
  })('codex', record)
}

it.each(['ask', 'full-access'] as const)('gives a chat outside any bot the Settings %s', (mode) => {
  expect(configured(null, mode)).toBe(mode)
})

it("gives a bot's chat the bot's pinned Ask over a Settings Full access", () => {
  expect(configured(makeTestBot({ permissionMode: 'ask' }), 'full-access')).toBe('ask')
})

it('gives a bot on Default the Settings default', () => {
  expect(configured(makeTestBot({ permissionMode: undefined }), 'full-access')).toBe('full-access')
})
