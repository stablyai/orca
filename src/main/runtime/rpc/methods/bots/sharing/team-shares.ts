// Who a bot is shared with, by Orca account or invited email: its owner adds and removes them in Orca.
import { randomUUID } from 'node:crypto'
import { parseBotAvatar } from '#shared/bot-avatar'
import type { Bot } from '#shared/bot-types'
import {
  withBotShareInvites,
  withBotShareRenewed,
  withBotSharesEmailed
} from '#shared/bots/sharing/bot-team-shares'
import {
  BotTeamSharesAdd,
  BotTeamSharesEveryone,
  BotTeamSharesRemove,
  BotTeamSharesResend
} from '#shared/rpc-contract/bots-team-shares-params'
import { defineMethod, InvalidArgumentError, type RpcContext } from '../../../core'
import { ownerOnly, requireTeamSharing } from '../access/caller-gates'
import { endBotShare } from '../../../../../bots/team-share/end-bot-share'
import { sendBotInviteEmail } from '../../../../../bots/team-share/bot-invite-email'

const OWNER_ONLY = 'Only your owner shares you with people, in Orca.'

/** Sharing is the owner's alone: never an agent's CLI, nor a teammate (admission refuses them too). */
function sharerOnly(context: RpcContext): void {
  ownerOnly(context, OWNER_ONLY)
  if (context.callerScope?.kind === 'bot-share') {
    throw new InvalidArgumentError(OWNER_ONLY)
  }
  // Off, the share list stays as stored until sharing is back.
  requireTeamSharing()
}

/** Emails each invite and marks the ones that went out; the share reaches them in Orca either way. */
async function emailInvites(
  context: RpcContext,
  bot: Bot,
  invites: readonly { shareId: string; email: string }[]
): Promise<{ bot: Bot; emailed: string[] }> {
  // One at a time: the cloud sends one invite per sharer at once and answers a second with 429.
  const avatar = parseBotAvatar(bot.avatar)
  const mascot = avatar?.kind === 'mascot' ? avatar.id : undefined
  const emailed: string[] = []
  for (const invite of invites) {
    const email = { to: invite.email, agentName: bot.name, ...(mascot ? { mascot } : {}) }
    if (await sendBotInviteEmail(context.runtime.botCloudAuth, email)) {
      emailed.push(invite.shareId)
    }
  }
  if (emailed.length === 0) {
    return { bot, emailed }
  }
  const at = Date.now()
  const marked = await context.runtime.parts.bots.records.update(bot.id, (saved) => ({
    shares: withBotSharesEmailed(saved.shares ?? [], new Set(emailed), at)
  }))
  return { bot: marked, emailed }
}

export const BOT_TEAM_SHARES_METHODS = [
  defineMethod({
    name: 'bots.teamShares.add',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: BotTeamSharesAdd,
    // added: the invites made now, each emailed before the answer; emails already on the list are kept.
    handler: async ({ botId, emails }, context) => {
      sharerOnly(context)
      const minted = new Set<string>()
      const saved = await context.runtime.parts.bots.records.update(botId, (current) => ({
        shares: withBotShareInvites(current.shares ?? [], emails, () => {
          const shareId = randomUUID()
          minted.add(shareId)
          return { shareId, addedAt: Date.now() }
        })
      }))
      const made = (saved.shares ?? []).filter((share) => minted.has(share.shareId))
      const { bot, emailed } = await emailInvites(context, saved, made)
      console.info('[bots] people added to the share list', {
        botId,
        count: made.length,
        emailed: emailed.length,
        deviceId: context.pairedDeviceId ?? null
      })
      return { bot, added: (bot.shares ?? []).filter((share) => minted.has(share.shareId)) }
    }
  }),
  defineMethod({
    name: 'bots.teamShares.resend',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: BotTeamSharesResend,
    handler: async ({ botId, shareId }, context) => {
      sharerOnly(context)
      const saved = context.runtime.parts.bots.records.list().find((entry) => entry.id === botId)
      const invite = saved?.shares?.find((share) => share.shareId === shareId)
      // A declined account is asked again under a new share id: its old one is never offered again.
      if (saved && invite?.kind === 'account' && invite.declinedAt !== undefined) {
        const { records } = context.runtime.parts.bots
        const renewedId = randomUUID()
        const origin = records.shareRoles.originOf(shareId)
        if (origin) {
          await records.shareRoles.save({ [renewedId]: origin })
        }
        const bot = await records.update(botId, (current) => ({
          shares: [
            ...withBotShareRenewed(current.shares ?? [], shareId, () => ({
              shareId: renewedId,
              addedAt: Date.now()
            }))
          ]
        }))
        return { bot, emailed: false }
      }
      if (!saved || invite?.kind !== 'invite') {
        throw new InvalidArgumentError('That invite is no longer on the share list.')
      }
      const { bot, emailed } = await emailInvites(context, saved, [invite])
      return { bot, emailed: emailed.length > 0 }
    }
  }),
  defineMethod({
    name: 'bots.teamShares.remove',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: BotTeamSharesRemove,
    handler: async ({ botId, shareId }, context) => {
      sharerOnly(context)
      const { records } = context.runtime.parts.bots
      const origin = records.shareRoles.originOf(shareId)
      const saved = records.list().find((entry) => entry.id === botId)
      if (origin && saved?.shares?.some((share) => share.shareId === shareId)) {
        if (!origin.byHandBefore) {
          throw new InvalidArgumentError('They have this bot because everyone on the team has it.')
        }
        // The access by hand goes; the team's stays.
        const { byHandBefore: _byHand, ...fromTeam } = origin
        await records.shareRoles.save({ [shareId]: fromTeam })
        return { bot: saved }
      }
      const bot = await endBotShare(context.runtime, botId, shareId)
      console.info('[bots] person removed from the share list', {
        botId,
        shareId,
        deviceId: context.pairedDeviceId ?? null
      })
      return { bot }
    }
  }),
  defineMethod({
    name: 'bots.teamShares.everyone',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: BotTeamSharesEveryone,
    // `on` turns it on or off; `refresh` reads the team first. everyone: null when there is no team.
    handler: async ({ botId, on, refresh }, context) => {
      sharerOnly(context)
      const { botTeamEveryone: team } = context.runtime
      if (on !== undefined) {
        await team?.set(botId, on)
      }
      return { everyone: (await team?.view(botId, refresh === true)) ?? null }
    }
  })
]
