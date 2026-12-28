// Who a bot is shared with, by Orca account or invited email: its owner adds and removes them in Orca.
import { randomUUID } from 'node:crypto'
import {
  withBotShareEmail,
  withBotShareInvites,
  withBotShareRenewed
} from '#shared/bots/sharing/bot-team-shares'
import {
  BotTeamSharesAdd,
  BotTeamSharesRemove,
  BotTeamSharesResend
} from '#shared/rpc-contract/bots-team-shares-params'
import { defineMethod, InvalidArgumentError, type RpcContext } from '../../../core'
import { ownerOnly, requireTeamSharing } from '../access/caller-gates'
import { removeBotShare } from '../../../../../bots/team-share/bot-share-access'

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

export const BOT_TEAM_SHARES_METHODS = [
  defineMethod({
    name: 'bots.teamShares.add',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: BotTeamSharesAdd,
    // added: the invites made now, each emailed once the cloud has it (BotInviteMail); emails already
    // on the list are kept.
    handler: async ({ botId, emails }, context) => {
      sharerOnly(context)
      const minted = new Set<string>()
      const bot = await context.runtime.bots.update(botId, (current) => ({
        shares: withBotShareInvites(current.shares ?? [], emails, () => {
          const shareId = randomUUID()
          minted.add(shareId)
          return { shareId, addedAt: Date.now() }
        })
      }))
      const added = (bot.shares ?? []).filter((share) => minted.has(share.shareId))
      console.info('[bots] people added to the share list', {
        botId,
        count: added.length,
        deviceId: context.pairedDeviceId ?? null
      })
      return { bot, added }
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
      const saved = context.runtime.bots.list().find((entry) => entry.id === botId)
      const invite = saved?.shares?.find((share) => share.shareId === shareId)
      // A declined account is asked again under a new share id: its old one is never offered again.
      if (saved && invite?.kind === 'account' && invite.declinedAt !== undefined) {
        const bot = await context.runtime.bots.update(botId, (current) => ({
          shares: [
            ...withBotShareRenewed(current.shares ?? [], shareId, () => ({
              shareId: randomUUID(),
              addedAt: Date.now()
            }))
          ]
        }))
        return { bot, emailed: false }
      }
      if (!saved || invite?.kind !== 'invite') {
        throw new InvalidArgumentError('That invite is no longer on the share list.')
      }
      const owed = await context.runtime.bots.update(botId, (current) => ({
        shares: withBotShareEmail(current.shares ?? [], shareId, { emailOwed: true })
      }))
      const emailed = await context.runtime.parts.bots.botInviteMail.send(botId, invite)
      return { bot: context.runtime.bots.list().find((bot) => bot.id === botId) ?? owed, emailed }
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
      const bot = await removeBotShare(
        {
          update: (id, edit) => context.runtime.bots.update(id, edit),
          devices: context.runtime.botShareDevices,
          automations: {
            list: () => context.runtime.listAutomationsForScope().automations,
            pause: async (ids) => {
              const results = await context.runtime.updateAutomations(
                ids.map((id) => ({ id, updates: { enabled: false } }))
              )
              for (const result of results) {
                if ('error' in result) {
                  console.warn('[bots] could not pause a removed teammate’s automation', {
                    botId,
                    automationId: result.id
                  })
                }
              }
            }
          }
        },
        botId,
        shareId
      )
      await context.runtime.parts.workspaceRemoval.teammateWorkspaceEnding.endUnshared()
      console.info('[bots] person removed from the share list', {
        botId,
        shareId,
        deviceId: context.pairedDeviceId ?? null
      })
      return { bot }
    }
  })
]
