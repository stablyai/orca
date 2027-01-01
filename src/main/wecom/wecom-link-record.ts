import { botWeComBots, type Bot, type BotMember, type BotWeComLink } from '#shared/bot-types'
import { BOT_MAX_CONNECTOR_WORKSPACES } from '#shared/bots/core/bot-record-schemas'
import type { ConnectorWeComBotStatus } from '#shared/connector-bot-wecom-contract'
import type { WeComBotCredential, WeComBotCredentialInput } from './wecom-credential-store'
import type { WeComHostApi } from './wecom-host-api'

export type UpdateWeComBotFn = (
  botId: string,
  updater: (saved: Bot) => Partial<Bot>
) => Promise<unknown>

export function wecomLinksAfter(
  bot: Pick<Bot, 'wecomBots'>,
  botWid: string | null,
  replace?: string
): BotWeComLink[] | null {
  const kept = botWeComBots(bot).filter((b) => b.wecomBotId !== botWid && b.wecomBotId !== replace)
  return kept.length < BOT_MAX_CONNECTOR_WORKSPACES ? kept : null
}

export function moveWeComGrants(
  members: readonly BotMember[],
  from: string,
  to: string
): BotMember[] {
  if (from === to) {
    return [...members]
  }
  const isWeCom = (m: BotMember, id: string) => m.source === 'wecom' && m.workspaceId === id
  const already = new Set(members.filter((m) => isWeCom(m, to)).map((m) => m.id))
  return members.flatMap((m) =>
    !isWeCom(m, from) ? [m] : already.has(m.id) ? [] : [{ ...m, workspaceId: to }]
  )
}

export function wecomLinkEdit(
  saved: Bot,
  link: BotWeComLink,
  replace?: string
): Partial<Bot> | null {
  const kept = wecomLinksAfter(saved, link.wecomBotId, replace)
  if (!kept) {
    return null
  }
  return {
    wecomBots: [...kept, link],
    ...(replace ? { members: moveWeComGrants(saved.members, replace, link.wecomBotId) } : {})
  }
}

export function wecomOwnerEdit(
  saved: Bot,
  botWid: string,
  owner: { ownerWeComUserId: string; ownerName?: string }
): Partial<Bot> {
  return {
    wecomBots: botWeComBots(saved).map((b) => (b.wecomBotId === botWid ? { ...b, ...owner } : b))
  }
}

export function wecomUnlinkEdit(saved: Bot, botWid: string): Partial<Bot> {
  return {
    wecomBots: botWeComBots(saved).filter((b) => b.wecomBotId !== botWid),
    members: saved.members.filter(
      (m) => !(m.source === 'wecom' && (!m.workspaceId || m.workspaceId === botWid))
    )
  }
}

/** Finalizes a deferred replaceBotWid swap once the new bot has claimed its owner. */
export function wecomReplaceFinalizeEdit(
  saved: Bot,
  oldBotWid: string,
  link: BotWeComLink
): Partial<Bot> {
  const kept = botWeComBots(saved).filter(
    (b) => b.wecomBotId !== oldBotWid && b.wecomBotId !== link.wecomBotId
  )
  return {
    wecomBots: [...kept, link],
    members: moveWeComGrants(saved.members, oldBotWid, link.wecomBotId)
  }
}

function linkFromCred(cred: WeComBotCredential): BotWeComLink {
  return {
    wecomBotId: cred.botWid,
    ...(cred.botName ? { botName: cred.botName } : {}),
    ...(cred.ownerUserId ? { ownerWeComUserId: cred.ownerUserId } : {}),
    ...(cred.ownerName ? { ownerName: cred.ownerName } : {})
  }
}

const commitTurns = new Map<string, Promise<unknown>>()

export async function commitWeComLink(
  host: Pick<WeComHostApi, 'attachBot' | 'detachBot' | 'getCredential'>,
  updateBot: UpdateWeComBotFn,
  cred: WeComBotCredentialInput,
  replace?: string
): Promise<{ status: ConnectorWeComBotStatus; hadLink: boolean } | null> {
  const run = async () => {
    const prev = await host.getCredential(cred.botWid)
    const status = await host.attachBot(
      !cred.installationId && prev?.installationId
        ? { ...cred, installationId: prev.installationId }
        : cred
    )
    let saved = false
    let hadLink = false
    try {
      await updateBot(cred.botId, (bot) => {
        hadLink = botWeComBots(bot).some((b) => b.wecomBotId === cred.botWid)
        const edit = wecomLinkEdit(bot, linkFromCred({ ...cred, updatedAt: '' }), replace)
        saved = edit !== null
        return edit ?? {}
      })
    } finally {
      if (!saved) {
        await (prev ? host.attachBot(prev) : host.detachBot(cred.botWid)).catch(() => undefined)
      }
    }
    if (!saved) {
      return null
    }
    if (replace && replace !== cred.botWid) {
      await host.detachBot(replace)
    }
    return { status, hadLink }
  }
  const turn = (commitTurns.get(cred.botWid) ?? Promise.resolve()).then(run, run)
  commitTurns.set(
    cred.botWid,
    turn.then(
      () => undefined,
      () => undefined
    )
  )
  return turn
}
