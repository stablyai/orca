// Who a bot is shared with, by Orca account or invited email: its owner adds and removes them in Orca,
// and an Admin its Members.
import { randomUUID } from 'node:crypto'
import { botShareOwnLevel, isTeamShareId } from '#shared/bots/sharing/bot-share-role'
import { isBotLevelsReleased } from '#shared/bots/sharing/bot-levels-release'
import { parseBotAvatar } from '#shared/bot-avatar'
import type { Bot } from '#shared/bot-types'
import { waitForPromiseWithSignal } from '#shared/concurrency/abort-signal-reason'
import {
  botShareUnemailed,
  botShareUsable,
  withBotShareInvites,
  withBotShareLevel,
  withBotShareRenewed,
  type BotAccountShare,
  type BotShare
} from '#shared/bots/sharing/bot-team-shares'
import {
  BotTeamSharesAdd,
  BotTeamSharesEveryone,
  BotTeamSharesRemove,
  BotTeamSharesResend,
  BotTeamSharesSetLevel
} from '#shared/rpc-contract/bots-team-shares-params'
import { botAccountDisplayName } from '#shared/bots/chats/bot-home-of'
import { FULL_ACCESS_SCOPED } from '../../../callers/rpc-method-callers'
import { teammateMayChangeBot } from '../../../callers/rpc-caller-scope'
import { actingShareScopeOf } from '../../../../../bots/team-share/teammate-view-caller'
import { changedBotAnswer } from '../../../../../bots/team-share/bot-share-scoped-view'
import { defineMethod, InvalidArgumentError, type RpcContext } from '../../../core'
import { ownerOnly, requireTeamSharing } from '../access/caller-gates'
import { renewedTeamShareId } from '../../../../../bots/team-share/team-offers'
import { endBotShare } from '../../../../../bots/team-share/end-bot-share'
import { sendBotInviteEmail } from '../../../../../bots/team-share/bot-invite-email'

const OWNER_ONLY = 'Only your owner shares you with people, in Orca.'

type Admin = { accountId: string; name: string }

/** Who changes the list: null for the owner, else the Admin by name. An Admin adds and removes Members;
 *  never an agent's CLI, nor a Member (admission refuses them too). */
function sharerOf(context: RpcContext): Admin | null {
  const { callerScope } = context
  if (callerScope?.kind !== 'bot-share') {
    sharerOnly(context)
    return null
  }
  ownerOnly(context, OWNER_ONLY)
  requireTeamSharing()
  const admin = teammateMayChangeBot(callerScope) ? actingShareScopeOf(callerScope) : null
  const share = admin && botSharePerson(context, admin)
  if (!share) {
    throw new InvalidArgumentError(OWNER_ONLY)
  }
  return { accountId: share.accountId, name: botAccountDisplayName(share) ?? share.email }
}

const botSharePerson = (
  { runtime }: RpcContext,
  { botId, accountId }: { botId: string; accountId: string }
): BotAccountShare | undefined =>
  runtime.parts.bots.records
    .list()
    .find((bot) => bot.id === botId)
    ?.shares?.find(
      (share): share is BotAccountShare =>
        share.kind === 'account' && share.accountId === accountId && botShareUsable(share)
    )

function membersOnly(share: BotShare): void {
  if (botShareOwnLevel(share) === 'admin') {
    throw new InvalidArgumentError('Only the owner can change an Admin.')
  }
}

/** The owner's alone: levels, and the team. */
function sharerOnly(context: RpcContext): void {
  ownerOnly(context, OWNER_ONLY)
  if (context.callerScope?.kind === 'bot-share') {
    throw new InvalidArgumentError(OWNER_ONLY)
  }
  // Off, the share list stays as stored until sharing is back.
  requireTeamSharing()
}

const shownTo = (context: RpcContext, admin: object | null, bot: Bot): Bot =>
  admin ? changedBotAnswer(context, bot).bot : bot

// All of one press, for everyone in it: over before a paired computer gives up on the call (15 s).
const PRESS_LIMIT_MS = 12_000
// By share id: a press that meets another's send takes its result, never a second email.
const sending = new Map<string, Promise<boolean>>()

/** Emails each invite the cloud has by now, once, and marks each as it goes out. The rest wait for
 *  Resend; the share reaches them in Orca either way. */
async function emailInvites(
  context: RpcContext,
  bot: Bot,
  invites: readonly BotShare[],
  admin: Admin | null
): Promise<{ bot: Bot; emailed: string[] }> {
  const { records } = context.runtime.parts.bots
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
  for (const invite of invites) {
    // Read again before each: a send takes seconds, and by now it may be removed or answered.
    const share = records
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
    // Another press sent its first email meanwhile.
    if (botShareUnemailed(invite) && !botShareUnemailed(share)) {
      emailed.push(invite.shareId)
      continue
    }
    const email = {
      to: invite.email,
      agentName: bot.name,
      ...(mascot ? { mascot } : {}),
      ...(admin ? { sharedBy: admin.accountId } : {}),
      requestId: `${invite.shareId}-${pressedAt}`
    }
    let send = sending.get(invite.shareId)
    if (!send) {
      send = sendBotInviteEmail(context.runtime.parts.bots.botCloudAuth, email, limit)
      sending.set(invite.shareId, send)
      // Held until the mark is final: a change already under way can save over it.
      void send
        .then((sent) =>
          sent ? records.shareEmailed(bot.id, invite.shareId, Date.now()) : undefined
        )
        .finally(() => sending.delete(invite.shareId))
    }
    if (await waitForPromiseWithSignal(send, limit).catch(() => false)) {
      emailed.push(invite.shareId)
    }
  }
  return { bot: records.list().find((entry) => entry.id === bot.id) ?? bot, emailed }
}

export const BOT_TEAM_SHARES_METHODS = [
  defineMethod({
    name: 'bots.teamShares.add',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: FULL_ACCESS_SCOPED },
    params: BotTeamSharesAdd,
    // added: the invites made now, each emailed before the answer; emails already on the list are kept.
    handler: async ({ botId, emails }, context) => {
      const admin = sharerOf(context)
      const minted = new Set<string>()
      const saved = await context.runtime.parts.bots.records.update(botId, (current) => ({
        shares: withBotShareInvites(current.shares ?? [], emails, () => {
          const shareId = randomUUID()
          minted.add(shareId)
          return {
            shareId,
            addedAt: Date.now(),
            ...(isBotLevelsReleased() ? { level: 'member' as const } : {}),
            ...(admin ? { addedBy: admin.name } : {})
          }
        })
      }))
      const made = (saved.shares ?? []).filter((share) => minted.has(share.shareId))
      const { bot, emailed } = await emailInvites(context, saved, made, admin)
      console.info('[bots] people added to the share list', {
        botId,
        count: made.length,
        emailed: emailed.length,
        deviceId: context.pairedDeviceId ?? null
      })
      const shown = shownTo(context, admin, bot)
      return {
        bot: shown,
        added: (admin ? (shown.shareViewer?.people ?? []) : (bot.shares ?? [])).filter((share) =>
          minted.has(share.shareId)
        )
      }
    }
  }),
  defineMethod({
    name: 'bots.teamShares.resend',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: FULL_ACCESS_SCOPED },
    params: BotTeamSharesResend,
    handler: async ({ botId, shareId, emailOnly }, context) => {
      const admin = sharerOf(context)
      const saved = context.runtime.parts.bots.records.list().find((entry) => entry.id === botId)
      const invite = saved?.shares?.find((share) => share.shareId === shareId)
      if (admin && invite) {
        membersOnly(invite)
      }
      // A declined account is asked again under a new share id: its old one is never offered again.
      const declined = invite?.kind === 'account' && invite.declinedAt !== undefined
      if (saved && declined && !emailOnly) {
        const { records } = context.runtime.parts.bots
        const renewedId = !botShareOwnLevel(invite)
          ? renewedTeamShareId(records.shareRoles.offeringTeam(botId), invite.accountId)
          : randomUUID()
        const bot = await records.update(botId, (current) => ({
          shares: [
            ...withBotShareRenewed(current.shares ?? [], shareId, () => ({
              shareId: renewedId,
              addedAt: Date.now()
            }))
          ]
        }))
        return { bot: shownTo(context, admin, bot), emailed: false }
      }
      // An account that answered, or was mailed, has nothing left to resend.
      const settled =
        declined ||
        (invite?.kind === 'account' && (invite.acceptedAt !== undefined || !invite.unemailed))
      if (!saved || !invite || settled) {
        throw new InvalidArgumentError('That invite is no longer on the share list.')
      }
      const { bot, emailed } = await emailInvites(context, saved, [invite], admin)
      return { bot: shownTo(context, admin, bot), emailed: emailed.length > 0 }
    }
  }),
  defineMethod({
    name: 'bots.teamShares.remove',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: FULL_ACCESS_SCOPED },
    params: BotTeamSharesRemove,
    handler: async ({ botId, shareId }, context) => {
      const admin = sharerOf(context)
      const { records } = context.runtime.parts.bots
      const { shareRoles } = records
      const share = records
        .list()
        .find((entry) => entry.id === botId)
        ?.shares?.find((entry) => entry.shareId === shareId)
      const fromTeam = share ? !botShareOwnLevel(share) : isTeamShareId(shareId)
      if (fromTeam && (shareRoles.teamOf(botId) || !shareRoles.readable())) {
        throw new InvalidArgumentError('They have this bot because everyone on the team has it.')
      }
      const bot = await endBotShare(
        context.runtime,
        botId,
        shareId,
        admin ? membersOnly : undefined
      )
      console.info('[bots] person removed from the share list', {
        botId,
        shareId,
        deviceId: context.pairedDeviceId ?? null
      })
      return { bot: shownTo(context, admin, bot) }
    }
  }),
  defineMethod({
    name: 'bots.teamShares.setLevel',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: BotTeamSharesSetLevel,
    handler: async ({ botId, shareId, level }, context) => {
      sharerOnly(context)
      if (!isBotLevelsReleased()) {
        throw new InvalidArgumentError('Levels aren’t available yet.')
      }
      const { records } = context.runtime.parts.bots
      const bot = await records.update(botId, ({ shares = [] }) => {
        const share = shares.find((entry) => entry.shareId === shareId)
        if (!share) {
          throw new InvalidArgumentError('They are no longer on the share list.')
        }
        // Share again names the level it gives, so it must not change while that question is open.
        if (share.kind === 'account' && share.declinedAt !== undefined) {
          throw new InvalidArgumentError('They declined. Share it with them again first.')
        }
        return { shares: withBotShareLevel(shares, shareId, level) }
      })
      console.info('[bots] level changed on the share list', {
        botId,
        shareId,
        level,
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
    // `on` turns it on or off for `team`; `refresh` reads the team first. everyone: null with no team.
    handler: async ({ botId, on, team, refresh }, context) => {
      sharerOnly(context)
      const { botTeamEveryone } = context.runtime.parts.bots
      if (on !== undefined && team) {
        await botTeamEveryone?.set(botId, team, on)
      }
      return { everyone: (await botTeamEveryone?.view(botId, refresh === true)) ?? null }
    }
  })
]
