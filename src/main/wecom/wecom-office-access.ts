// Active paired WeCom links and the owner-turn gate for office discovery/execution.
import { botWeComBots, type Bot } from '#shared/bot-types'
import { actsForOwner } from '#shared/bots/access/bot-acts-for'
import type { LocalActionContext } from '../local-connectors/chat-actions'
import type { Failure, Link, WeComActionHost } from './wecom-action-types'

const fail = (refusal: string, message: string): Failure => ({ ok: false, refusal, message })

function linkBotWidFromWorkspace(workspace: string): string | null {
  const trimmed = workspace.trim()
  if (!trimmed.startsWith('wecom:') || !trimmed.endsWith(':workspace')) {
    return null
  }
  try {
    const botWid = decodeURIComponent(trimmed.slice('wecom:'.length, -':workspace'.length))
    return botWid || null
  } catch {
    return null
  }
}

export async function activeWeComLinks(
  host: WeComActionHost,
  bot: Bot,
  workspaceRef?: string
): Promise<Link[] | Failure> {
  const links = botWeComBots(bot)
  if (links.length === 0) {
    return fail('not_connected', 'This bot has no WeCom Smart Bot connected.')
  }
  let scoped = links
  if (workspaceRef?.trim()) {
    const botWid = linkBotWidFromWorkspace(workspaceRef)
    if (!botWid) {
      return fail(
        'invalid_args',
        'Pass a WeCom workspace ref from `orca bot connectors` to --workspace.'
      )
    }
    scoped = links.filter((l) => l.wecomBotId === botWid)
    if (scoped.length === 0) {
      return fail('not_connected', "That WeCom bot isn't connected to this bot.")
    }
  }
  const active: Link[] = []
  for (const l of scoped) {
    const cred = await host.getCredential(l.wecomBotId)
    const ownerUserId = cred?.ownerUserId ?? l.ownerWeComUserId
    if (cred && cred.botId === bot.id && ownerUserId) {
      active.push({
        botWid: l.wecomBotId,
        cred,
        ownerUserId,
        label: cred.botName || l.botName || l.wecomBotId
      })
    }
  }
  if (active.length === 0) {
    return fail(
      'not_connected',
      'No WeCom Smart Bot for this bot is claimed by an owner yet. Finish pairing under Connectors → WeCom first.'
    )
  }
  return active
}

/** Office tools run with the bot's admin-granted token, so only the owner's own turn may call them. */
export async function wecomOfficeOwnerRefusal(
  context: Pick<LocalActionContext, 'readIsFor'>
): Promise<Failure | null> {
  const asker = await context
    .readIsFor()
    .catch((): { kind: 'unknown'; notOwner: true } => ({ kind: 'unknown', notOwner: true }))
  if (actsForOwner([asker])) {
    return null
  }
  return fail(
    'refused',
    'WeCom office tools are available only to the bot’s owner. Ask the owner to run this request.'
  )
}
