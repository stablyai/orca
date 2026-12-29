// Who a bot is shared with, by Orca account or invited email: its owner adds and removes them in Orca.
import { randomUUID } from 'node:crypto'
import { parseBotAvatar } from '#shared/bot-avatar'
import { waitForPromiseWithSignal } from '#shared/concurrency/abort-signal-reason'
import type { Bot } from '#shared/bot-types'
import {
  withBotShareInvites,
  withBotShareRenewed,
  withBotSharesEmailed
} from '#shared/bots/sharing/bot-team-shares'
import {
  BotTeamSharesAdd,
  BotTeamSharesRemove,
  BotTeamSharesResend
} from '#shared/rpc-contract/bots-team-shares-params'
import { defineMethod, InvalidArgumentError, type RpcContext } from '../../../core'
import { ownerOnly, requireTeamSharing } from '../access/caller-gates'
import { removeBotShare } from '../../../../../bots/team-share/bot-share-access'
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

// All of one press, for everyone in it: over before a paired computer gives up on the call (15 s).
const PRESS_LIMIT_MS = 12_000

/** Emails each invite the cloud has by now, once, and marks each as it goes out. The rest wait for
 *  Resend; the share reaches them in Orca either way. */
async function emailInvites(
  context: RpcContext,
  bot: Bot,
  invites: readonly { shareId: string; email: string }[]
): Promise<{ bot: Bot; emailed: string[] }> {
  const cloud = context.runtime.parts.bots.getConnectorCloud()
  const account = cloud?.signedInAccount() ?? null
  const pressedAt = Date.now()
  const limit = AbortSignal.timeout(PRESS_LIMIT_MS)
  const held = await cloud?.sharesHeld(invites.map((invite) => invite.shareId))
  // One at a time: the cloud sends one invite per sharer at once and answers a second with 429.
  // So nobody gains from sending side by side.
  const avatar = parseBotAvatar(bot.avatar)
  const mascot = avatar?.kind === 'mascot' ? avatar.id : undefined
  const emailed: string[] = []
  let marked = bot
  for (const invite of invites) {
    // Read again before each: a send takes seconds, and by now it may be removed or answered.
    const share = context.runtime.parts.bots.records
      .list()
      .find((entry) => entry.id === bot.id)
      ?.shares?.find((entry) => entry.shareId === invite.shareId)
    if (
      limit.aborted ||
      !held?.includes(invite.shareId) ||
      cloud?.signedInAccount() !== account ||
      !share ||
      (share.kind === 'account' && (share.acceptedAt ?? share.declinedAt) !== undefined)
    ) {
      console.warn('[bots] invite email not sent', { step: 'share', reason: 'not-ready' })
      continue
    }
    const email = {
      to: invite.email,
      agentName: bot.name,
      ...(mascot ? { mascot } : {}),
      requestId: `${invite.shareId}-${pressedAt}`
    }
    if (await sendBotInviteEmail(context.runtime.parts.bots.botCloudAuth, email, limit)) {
      const at = Date.now()
      emailed.push(invite.shareId)
      const mark = context.runtime.parts.bots.records.update(bot.id, (saved) => ({
        shares: withBotSharesEmailed(saved.shares ?? [], new Set([invite.shareId]), at)
      }))
      // The email is out either way: a refused or slow write neither fails the press nor stops the rest.
      marked = await waitForPromiseWithSignal(mark, limit).catch(() => {
        console.warn('[bots] invite email sent', { step: 'mark', reason: 'not-saved-in-time' })
        return marked
      })
    }
  }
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
        const bot = await context.runtime.parts.bots.records.update(botId, (current) => ({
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
      const bot = await removeBotShare(
        {
          update: (id, edit) => context.runtime.parts.bots.records.update(id, edit),
          devices: context.runtime.parts.host.botShareDevices,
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
