// Who a bot is shared with, by Orca account or invited email, with full access or as View only: its
// owner adds and removes them in Orca.
import { randomUUID } from 'node:crypto'
import { isTeamShareId } from '#shared/bots/sharing/bot-share-role'
import { parseBotAvatar } from '#shared/bot-avatar'
import type { Bot } from '#shared/bot-types'
import { waitForPromiseWithSignal } from '#shared/concurrency/abort-signal-reason'
import {
  botShareUnemailed,
  withBotShareRenewed,
  type BotShare
} from '#shared/bots/sharing/bot-team-shares'
import {
  botInvitedShares,
  botShareListOf,
  withBotInvitesOn,
  withBotShareListEdited,
  type BotShareListName
} from '#shared/bots/sharing/bot-view-only-shares'
import { viewOnlyText } from '#shared/bots/sharing/bot-view-only-text'
import {
  BotSharePageRead,
  BotTeamSharesAdd,
  BotTeamSharesEveryone,
  BotTeamSharesRemove,
  BotTeamSharesResend,
  BotTeamSharesSetPage
} from '#shared/rpc-contract/bots-team-shares-params'
import { SHARE_BY_BOT } from '#shared/bots/sharing/bot-share-rpc-methods'
import type { RpcResultByMethod } from '#shared/rpc-contract/rpc-result-by-method'
import { MEMBER_SCOPED } from '../../../callers/rpc-method-callers'
import { defineMethod, InvalidArgumentError, type RpcContext } from '../../../core'
import { ownerOnly, requireTeamSharing } from '../access/caller-gates'
import { readBotSharePage } from '../../../../../bots/team-share/bot-share-page-read'
import { renewedTeamShareId } from '../../../../../bots/team-share/team-offers'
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

// All of one press, for everyone in it: over before a paired computer gives up on the call (15 s).
const PRESS_LIMIT_MS = 12_000
// By share id: a press that meets another's send takes its result, never a second email.
const sending = new Map<string, Promise<boolean>>()

/** Emails each invite the cloud has by now, once, and marks each as it goes out. The rest wait for
 *  Resend; the share reaches them in Orca either way. */
async function emailInvites(
  context: RpcContext,
  bot: Bot,
  invites: readonly BotShare[]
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
    const current = records.list().find((entry) => entry.id === bot.id)
    const share =
      current && botInvitedShares(current).find((entry) => entry.shareId === invite.shareId)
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
      agentName:
        botShareListOf(bot, invite.shareId) === 'viewOnlyShares'
          ? viewOnlyText(bot.name)
          : bot.name,
      ...(mascot ? { mascot } : {}),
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

/** Invites these people on `list`. added: the invites made now, each emailed before the answer; people
 *  already on either list by hand are kept as they are. What somebody added as View only has through the
 *  team ends here. */
async function addPeople(
  context: RpcContext,
  { botId, emails }: { botId: string; emails: readonly string[] },
  list: BotShareListName
): Promise<{ bot: Bot; added: BotShare[] }> {
  sharerOnly(context)
  const minted = new Set<string>()
  const saved = await context.runtime.parts.bots.records.update(botId, (current) =>
    withBotInvitesOn(current, list, emails, () => {
      const shareId = randomUUID()
      minted.add(shareId)
      return { shareId, addedAt: Date.now() }
    })
  )
  if (list === 'viewOnlyShares') {
    await context.runtime.parts.bots.botTeamEveryone?.endLimited(botId)
  }
  const made = (saved[list] ?? []).filter((share) => minted.has(share.shareId))
  const { bot, emailed } = await emailInvites(context, saved, made)
  console.info('[bots] people added to the share list', {
    botId,
    list,
    count: made.length,
    emailed: emailed.length,
    deviceId: context.pairedDeviceId ?? null
  })
  return { bot, added: (bot[list] ?? []).filter((share) => minted.has(share.shareId)) }
}

export const BOT_TEAM_SHARES_METHODS = [
  defineMethod({
    name: 'bots.sharePage.read',
    permission: 'workspace',
    share: SHARE_BY_BOT,
    callers: { phone: 'refused', teammate: MEMBER_SCOPED },
    params: BotSharePageRead,
    handler: async (_params, { runtime, callerScope }) => {
      if (callerScope?.kind !== 'bot-share' || !callerScope.viewOnly) {
        throw new InvalidArgumentError(
          'Only people an agent is shared with as View only read this page.'
        )
      }
      return {
        page: await readBotSharePage(runtime, callerScope)
      } satisfies RpcResultByMethod['bots.sharePage.read']
    }
  }),
  defineMethod({
    name: 'bots.teamShares.add',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: BotTeamSharesAdd,
    handler: (params, context) => addPeople(context, params, 'shares')
  }),
  defineMethod({
    name: 'bots.teamShares.addViewOnly',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: BotTeamSharesAdd,
    handler: (params, context) => addPeople(context, params, 'viewOnlyShares')
  }),
  defineMethod({
    name: 'bots.teamShares.setPage',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: BotTeamSharesSetPage,
    handler: async ({ botId, part, shown }, context) => {
      sharerOnly(context)
      const bot = await context.runtime.parts.bots.records.update(botId, ({ sharePage }) => {
        const { [part]: _shown, ...others } = sharePage ?? {}
        const next = { ...others, ...(shown ? { [part]: true as const } : {}) }
        return { sharePage: Object.values(next).some(Boolean) ? next : undefined }
      })
      console.info('[bots] a part of the view-only page changed', { botId, part, shown })
      return { bot }
    }
  }),
  defineMethod({
    name: 'bots.teamShares.resend',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: BotTeamSharesResend,
    handler: async ({ botId, shareId, emailOnly }, context) => {
      sharerOnly(context)
      const saved = context.runtime.parts.bots.records.list().find((entry) => entry.id === botId)
      const invite = saved && botInvitedShares(saved).find((share) => share.shareId === shareId)
      // A declined account is asked again under a new share id: its old one is never offered again.
      const declined = invite?.kind === 'account' && invite.declinedAt !== undefined
      if (saved && declined && !emailOnly) {
        const { records } = context.runtime.parts.bots
        const renewedId = isTeamShareId(shareId)
          ? renewedTeamShareId(records.shareRoles.offeringTeam(botId), invite.accountId)
          : randomUUID()
        const bot = await records.update(botId, (current) =>
          withBotShareListEdited(current, shareId, (shares) =>
            withBotShareRenewed(shares, shareId, () => ({
              shareId: renewedId,
              addedAt: Date.now()
            }))
          )
        )
        return { bot, emailed: false }
      }
      // An account that answered, or was mailed, has nothing left to resend.
      const settled =
        declined ||
        (invite?.kind === 'account' && (invite.acceptedAt !== undefined || !invite.unemailed))
      if (!saved || !invite || settled) {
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
      const { shareRoles } = context.runtime.parts.bots.records
      if (isTeamShareId(shareId) && (shareRoles.teamOf(botId) || !shareRoles.readable())) {
        throw new InvalidArgumentError('They have this bot because everyone on the team has it.')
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
