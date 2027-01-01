// Capabilities report for the WeCom LocalChatActions adapter.
import { botMembersFrom, botWeComBots, type Bot } from '#shared/bot-types'
import { foldSearchText } from '#shared/locale-lowercase-index'
import { inlineUntrusted } from '#shared/quoted-text-fence'
import type { LocalChatConnectorState } from '#shared/bots/connectors/bot-connectors-view'
import { parseWeComPlaceRef, wecomPlaceRef } from '#shared/connectors/wecom-addressing'
import type { LocalChatActionRuntime, LocalResultPlace } from '../local-connectors/chat-actions'
import { localLinksState } from '../local-connectors/local-links-state'
import { localGroupAllowed } from '../local-connectors/sender-role'
import type { WeComActionHost } from './wecom-action-types'
import { wecomConnectorOn } from './wecom-switch'

const OFFICE_VERBS = ['tools', 'call'] as const
const OFFICE_RESTRICTIONS = ['office APIs require admin scope grants under 智能机器人 → 可使用权限']

export async function wecomCapabilities(
  bot: Bot,
  host: WeComActionHost | null
): Promise<LocalChatConnectorState | null> {
  const links = botWeComBots(bot)
  const on = wecomConnectorOn()
  const problems = await Promise.all(
    links.map(async (link) => {
      if (!host) {
        return { dead: true, text: 'WeCom host is unavailable.' }
      }
      const cred = await host.getCredential(link.wecomBotId)
      if (!cred || cred.botId !== bot.id || !cred.ownerUserId) {
        return { dead: true }
      }
      const diag = await host.diagnostics(link.wecomBotId)
      if (diag.connectionState === 'auth_error') {
        return {
          dead: true,
          text: `WeCom rejected credentials for ${link.botName || link.wecomBotId}.`
        }
      }
      if (diag.connectionState === 'paused') {
        return {
          text: `WeCom connection ${link.botName || link.wecomBotId} is paused by another host.`
        }
      }
      return null
    })
  )
  const restrictions = on
    ? [
        'no history',
        'no reactions or message edits',
        'active push limit: 30/min, 1000/hour per chat'
      ]
    : ['WeCom is turned off']
  const officeReady = problems.some((p) => p !== null && !p.dead)
  return {
    source: 'wecom',
    tool: 'orca wecom',
    actsAs: 'bot',
    ...(!on
      ? { available: false, unavailableReason: 'WeCom is turned off on this host.', restrictions }
      : localLinksState(problems, 'WeCom is offline or not claimed yet.', [
          ...restrictions,
          ...(officeReady ? OFFICE_RESTRICTIONS : [])
        ])),
    verbs: on ? ['find', 'post', 'attach', ...OFFICE_VERBS] : ['find', 'post', 'attach']
  }
}

export async function wecomResultPlace(
  runtime: LocalChatActionRuntime,
  bot: Bot,
  written: string,
  resolveHost: (runtime: LocalChatActionRuntime) => Promise<WeComActionHost | null>
): Promise<LocalResultPlace> {
  const typed = written.trim()
  const parsed = typed.startsWith('wecom:') ? parseWeComPlaceRef(typed) : null
  const host = await resolveHost(runtime)
  const links = host ? botWeComBots(bot) : []
  const groups: { botWid: string; chatId: string; label: string }[] = []
  for (const link of links) {
    const seen = host?.listSeenGroupRefs?.(link.wecomBotId) ?? []
    for (const g of seen) {
      const m = /^wecom:[^:]*:group:(.+)$/.exec(g.ref)
      if (m && localGroupAllowed(bot, 'wecom', link.wecomBotId, m[1])) {
        groups.push({ botWid: link.wecomBotId, chatId: m[1], label: g.label })
      }
    }
    for (const m of botMembersFrom(bot.members, 'wecom')) {
      if (m.kind === 'group' && m.workspaceId === link.wecomBotId) {
        groups.push({ botWid: link.wecomBotId, chatId: m.id, label: m.name || m.id })
      }
    }
  }
  const needle = foldSearchText(typed)
  const first = groups.find(
    (g) =>
      (parsed &&
        parsed.kind === 'group' &&
        parsed.botWid === g.botWid &&
        parsed.chatId === g.chatId) ||
      (!parsed &&
        needle.length > 0 &&
        (foldSearchText(g.chatId) === needle || foldSearchText(g.label).includes(needle)))
  )
  if (!host || !first) {
    throw new Error(
      host
        ? `Results go to a WeCom group on Who can ask that the bot has seen, by its name or ref, not "${written}".`
        : "WeCom isn't running on this computer. Try again in a moment."
    )
  }
  const ref = wecomPlaceRef({ botWid: first.botWid, chatId: first.chatId, kind: 'group' })
  return {
    ref,
    label: `${inlineUntrusted(first.label, 64)} (WeCom group)`,
    hasPerson: async (person) =>
      botMembersFrom(bot.members, 'wecom').some(
        (m) => !m.kind && m.workspaceId === first.botWid && m.id === person.userId
      )
  }
}
