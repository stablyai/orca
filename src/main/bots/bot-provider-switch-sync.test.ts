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
  expect(configured(null, mode)).toEqual({ mode, agentOverride: false })
})

it("gives a bot's chat the bot's pinned Ask over a Settings Full access", () => {
  expect(configured(makeTestBot({ permissionMode: 'ask' }), 'full-access')).toEqual({
    mode: 'ask',
    agentOverride: false
  })
})

it('gives a bot on Default the Settings default', () => {
  expect(configured(makeTestBot({ permissionMode: undefined }), 'full-access')).toEqual({
    mode: 'full-access',
    agentOverride: false
  })
})

it('marks per-agent Settings overrides for non-bot and Default-bot chats, but not pinned bots', () => {
  const settings = {
    agentPermissionDefault: 'full-access' as const,
    agentPermissionOverrides: { codex: 'own' as const }
  }
  const read = (bot: Bot | null) =>
    createConfiguredPermissionMode({
      botOfRecord: () => bot,
      getSettings: () => settings
    })('codex', record)
  expect(read(null)).toEqual({ mode: 'own', agentOverride: true })
  expect(read(makeTestBot({ permissionMode: undefined }))).toEqual({
    mode: 'own',
    agentOverride: true
  })
  expect(read(makeTestBot({ permissionMode: 'full-access' }))).toEqual({
    mode: 'full-access',
    agentOverride: false
  })
})
