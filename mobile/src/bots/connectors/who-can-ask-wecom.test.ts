import { expect, it, vi } from 'vitest'
import type { Translate } from '../../i18n/mobile-i18n'
import { phoneBotSchema } from '../core/host-bots-operations'
import { triage } from '../send-to-bot/task-bot.test-fixture'
import { chatAppConnectors } from './who-can-ask-chat-apps'

vi.mock('../../query/host-read-client', () => ({
  hostReadClient: () => ({})
}))

const t: Translate = (_key, fallback, options) =>
  fallback.replace(/\{\{(\w+)\}\}/g, (_, name: string) => String(options?.[name]))

it('gives WeCom an emptyHint telling people to message the bot first', () => {
  const bot = phoneBotSchema.parse({
    ...triage,
    name: 'Reviewer',
    wecomBots: [{ wecomBotId: 'ww_1', botName: 'Ops', ownerWeComUserId: 'u-owner' }],
    members: [{ id: 'u-owner', name: 'Owner', source: 'wecom', workspaceId: 'ww_1' }]
  })
  const lists = chatAppConnectors({
    client: null,
    bot,
    hostName: 'This computer',
    t,
    titled: (service, place) => (place ? `${service} · ${place}` : service),
    canFind: true,
    discordOwnerIds: []
  })
  const wecom = lists.wecom[0]!
  expect(wecom.emptyHint).toBeDefined()
  expect(wecom.emptyHint?.title).toBeTruthy()
  expect(wecom.emptyHint?.detail).toMatch(/message/i)
  expect(wecom.emptyHint?.detail).toMatch(/first/i)
})
