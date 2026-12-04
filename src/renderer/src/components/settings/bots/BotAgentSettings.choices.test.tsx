// A bot's Settings > Agent and model lists only the agents enabled and installed on its host, never
// the chats that would install an agent first, and keeps the bot's own agent listed regardless.
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import type { NewTabAgentMenuRow } from '../../../../../shared/agent-launch/picker/agent-launch-picker-rows'
import type { BotAgent } from '../../../../../shared/bot-types'
import { makeTestBot } from '../../../../../shared/bots/bot.test-fixture'

const menu = vi.hoisted(() => {
  const rows: NewTabAgentMenuRow[] = []
  return { rows }
})

vi.mock('@/components/agent/launch-menu/use-new-tab-agent-menu-rows', () => ({
  useAgentMenuObservation: () => ({
    model: {
      state: 'settled',
      rows: menu.rows,
      detection: { detectedIds: ['claude', 'codex', 'grok'], isLoading: false }
    },
    preferences: {}
  })
}))
vi.mock('@/components/bots/BotAgentLaunchPicker', () => ({
  BotAgentLaunchPicker: ({ choices }: { choices: readonly BotAgent[] }) => (
    <ul>
      {choices.map((agent) => (
        <li key={agent} data-agent={agent} />
      ))}
    </ul>
  )
}))
vi.mock('@/components/wsl-host-mark/WslHostMark', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useWslHostDistro: () => null
}))
vi.mock('@/lib/bot-hosts', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  botHostTarget: () => ({ kind: 'local' })
}))
vi.mock('@/components/bots/bot-home-chat-confirm', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useConfirmBotAgentSwitch: () => async () => true
}))
vi.mock('@/i18n/use-translate', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useTranslate: () => (_key: string, fallback: string) => fallback
}))
vi.mock('./use-bot-settings-model', () => ({ useBotSettingsModel: () => undefined }))

import { BotAgentSettings } from './BotGeneralSettings'

function listedAgents(agent: BotAgent): string[] {
  const html = renderToStaticMarkup(
    <BotAgentSettings bot={makeTestBot({ agent })} update={async () => null} />
  )
  return [...html.matchAll(/data-agent="([^"]+)"/g)].map((match) => match[1])
}

describe('BotAgentSettings agent choices', () => {
  it('lists only the agents enabled on the host, and the bot’s own agent even when turned off', () => {
    // Claude and Codex are enabled and installed; Grok, the bot's agent, is turned off in Agent
    // settings, so the menu has no row for it; Kimi and Cursor are only offered as chats that
    // install them first.
    menu.rows = [
      { kind: 'chat', agent: 'claude' },
      { kind: 'cli', agent: 'codex', chat: true },
      { kind: 'chat', agent: 'kimi', setup: true },
      { kind: 'chat', agent: 'cursor', setup: true }
    ]
    expect(listedAgents('grok')).toEqual(['claude', 'codex', 'grok'])
  })
})
