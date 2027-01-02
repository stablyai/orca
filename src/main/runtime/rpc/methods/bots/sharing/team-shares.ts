// Who a bot is shared with, by Orca account or invited email: its owner adds and removes them in Orca,
// and an Admin its Members.
import { randomUUID } from 'node:crypto'
import { getAppEnvironment } from '#shared/app-lifecycle/app-environment'
import { loadOrCreateHostInstallationId } from '../../../../hosts/platform-probe/host-descriptor'
import {
  botMemberRefusalText,
  botShareOwnLevel,
  isTeamShareId,
  type BotTeam
} from '#shared/bots/sharing/bot-share-role'
import { isBotLevelsReleased } from '#shared/bots/sharing/bot-levels-release'
import { parseBotAvatar } from '#shared/bot-avatar'
import type { Bot } from '#shared/bot-types'
import { waitForPromiseWithSignal } from '#shared/concurrency/abort-signal-reason'
import {
  botShareUnemailed,
  botShareUsable,
  normalizeShareEmail,
  withBotShareInvites,
  withBotLevelsSeen,
  withBotShareLevel,
  withBotShareRenewed,
  type BotShare
} from '#shared/bots/sharing/bot-team-shares'
import {
  BotTeamSharesAdd,
  BotTeamSharesAskOwner,
  BotTeamSharesEndOwnerAsk,
  BotTeamSharesEveryone,
  BotTeamSharesRemove,
  BotTeamSharesResend,
  BotTeamSharesLevelsSeen,
  BotTeamSharesSetLevel
} from '#shared/rpc-contract/bots-team-shares-params'
import { SHARE_BY_BOT } from '#shared/bots/sharing/bot-share-rpc-methods'
import { botAccountDisplayName } from '#shared/bots/chats/bot-home-of'
import { FULL_ACCESS_SCOPED, MEMBER_SCOPED } from '../../../callers/rpc-method-callers'
import { teammateMayChangeBot } from '../../../callers/rpc-caller-scope'
import { actingShareScopeOf } from '../../../../../bots/team-share/teammate-view-caller'
import { changedBotAnswer } from '../../../../../bots/team-share/bot-share-scoped-view'
import {
  getOrcaServerSignIn,
  resolveOrcaServerSignIn
} from '../../../../../orca-profiles/orca-server-sign-in-slot'
import { defineMethod, InvalidArgumentError, type RpcContext } from '../../../core'
import { ownerOnly, requireTeamSharing } from '../access/caller-gates'
import { renewedTeamShareId } from '../../../../../bots/team-share/team-offers'
import { usableAccountShare } from '../../../../../bots/team-share/bot-share-access'
import { endBotShare } from '../../../../../bots/team-share/end-bot-share'
import { sendBotInviteEmail } from '../../../../../bots/team-share/bot-invite-email'

const OWNER_ONLY = 'Only your owner shares you with people, in Orca.'
const FROM_TEAM = 'They have this bot because everyone on the team has it.'

type Admin = { accountId: string; name: string; email: string }

/** Who changes the list: null for the owner, else the Admin. An Admin adds and removes Members;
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
  const share = admin && usableAccountShare(sharesNow(context, admin.botId), admin.accountId)
  if (!share) {
    throw new InvalidArgumentError(OWNER_ONLY)
  }
  return {
    accountId: share.accountId,
    name: botAccountDisplayName(share) ?? share.email,
    email: share.email
  }
}

const sharesNow = ({ runtime }: RpcContext, botId: string): readonly BotShare[] =>
  runtime.parts.bots.records.list().find((bot) => bot.id === botId)?.shares ?? []

/** Asked of the list as each change is saved: the owner may have taken the level back meanwhile. */
function stillAdmin(admin: Admin | null, shares: readonly BotShare[]): void {
  const own = admin && usableAccountShare(shares, admin.accountId)
  if (admin && (!own || botShareOwnLevel(own) !== 'admin')) {
    throw new InvalidArgumentError(botMemberRefusalText([]))
  }
}

/** As `stillAdmin`, for a change to one person: an Admin's are the Members added by hand. */
function mayChange(admin: Admin | null, share: BotShare, shares: readonly BotShare[]): void {
  stillAdmin(admin, shares)
  const level = botShareOwnLevel(share)
  if (admin && level !== 'member') {
    throw new InvalidArgumentError(level ? 'Only the owner can change an Admin.' : FROM_TEAM)
  }
}

function allowed(check: () => void): boolean {
  try {
    check()
    return true
  } catch {
    return false
  }
}

/** The addresses an Admin may add: whoever is on the list or in the bot's team stays as they are. */
function newToTheBot(
  emails: readonly string[],
  shares: readonly BotShare[],
  team: BotTeam | undefined
): string[] {
  const owner = getOrcaServerSignIn()?.status()
  const known = new Set([...shares, ...(team?.people ?? [])].map(({ email }) => email))
  if (owner?.state === 'signed-in' && owner.email) {
    known.add(normalizeShareEmail(owner.email))
  }
  const added = emails.filter((email) => !known.has(normalizeShareEmail(email)))
  if (added.length === 0) {
    throw new InvalidArgumentError('They already have this bot, or were already asked.')
  }
  return added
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

const CANT_ASK = 'Couldn’t ask them. Try again.'
const NOT_ON_TEAM = 'They aren’t on your team.'

function ownerAskNow(context: RpcContext, botId: string): Bot {
  const bot = context.runtime.parts.bots.records.listing().bots.find(({ id }) => id === botId)
  if (!bot) {
    throw new InvalidArgumentError('That bot is gone.')
  }
  return bot
}

const addedByOf = (admin: Admin | null): Pick<BotShare, 'addedBy'> =>
  admin ? { addedBy: { name: admin.name, email: admin.email } } : {}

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
    const shares = sharesNow(context, bot.id)
    const share = shares.find((entry) => entry.shareId === invite.shareId)
    if (
      limit.aborted ||
      !held?.includes(invite.shareId) ||
      cloud?.signedInAccount() !== account ||
      !share ||
      !allowed(() => mayChange(admin, share, shares)) ||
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
      if (admin) {
        // Right after a start it may not be loaded yet, and `newToTheBot` asks it for the owner's address.
        await resolveOrcaServerSignIn()
      }
      const minted = new Set<string>()
      const { records } = context.runtime.parts.bots
      const saved = await records.update(botId, ({ shares = [] }) => {
        stillAdmin(admin, shares)
        const added = admin ? newToTheBot(emails, shares, records.shareRoles.teamOf(botId)) : emails
        return {
          shares: withBotShareInvites(shares, added, () => {
            const shareId = randomUUID()
            minted.add(shareId)
            return {
              shareId,
              addedAt: Date.now(),
              ...(admin || isBotLevelsReleased() ? { level: 'member' as const } : {}),
              ...addedByOf(admin)
            }
          })
        }
      })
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
      if (saved && invite) {
        mayChange(admin, invite, saved.shares ?? [])
      }
      // A declined account is asked again under a new share id: its old one is never offered again.
      const declined = invite?.kind === 'account' && invite.declinedAt !== undefined
      if (saved && declined && !emailOnly) {
        const { records } = context.runtime.parts.bots
        const renewedId = !botShareOwnLevel(invite)
          ? renewedTeamShareId(records.shareRoles.offeringTeam(botId), invite.accountId)
          : randomUUID()
        const bot = await records.update(botId, ({ shares = [] }) => {
          const asked = shares.find((share) => share.shareId === shareId)
          if (asked) {
            mayChange(admin, asked, shares)
          }
          return {
            shares: [
              ...withBotShareRenewed(shares, shareId, () => ({
                shareId: renewedId,
                addedAt: Date.now(),
                addedBy: undefined,
                ...addedByOf(admin)
              }))
            ]
          }
        })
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
        throw new InvalidArgumentError(FROM_TEAM)
      }
      const bot = await endBotShare(context.runtime, botId, shareId, (ending, shares) =>
        mayChange(admin, ending, shares)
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
    name: 'bots.teamShares.askOwner',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: BotTeamSharesAskOwner,
    handler: async ({ botId, shareId, seen }, context) => {
      sharerOnly(context)
      const { records, botTeamEveryone } = context.runtime.parts.bots
      const share = sharesNow(context, botId).find((entry) => entry.shareId === shareId)
      const team = botTeamEveryone?.ownTeam()
      const { nextOwner } = ownerAskNow(context, botId)
      if (!team || !nextOwner?.canAsk || share?.kind !== 'account' || !botShareUsable(share)) {
        throw new InvalidArgumentError(CANT_ASK)
      }
      const error = await records.ownerOffers.make(
        botId,
        {
          orgId: team.orgId,
          orgName: team.teamName || undefined,
          to: share.accountId,
          installationId: await loadOrCreateHostInstallationId(
            getAppEnvironment().getPath('userData')
          )
        },
        seen
      )
      if (error) {
        console.warn('[bots] could not ask somebody to be a bot’s owner', { botId, error })
        throw new InvalidArgumentError(error === 'not_on_team' ? NOT_ON_TEAM : CANT_ASK)
      }
      return { bot: ownerAskNow(context, botId) }
    }
  }),
  defineMethod({
    name: 'bots.teamShares.endOwnerAsk',
    permission: 'workspace',
    share: SHARE_BY_BOT,
    callers: { phone: 'refused', teammate: MEMBER_SCOPED },
    params: BotTeamSharesEndOwnerAsk,
    handler: async ({ botId, offerId }, context) => {
      const person = actingShareScopeOf(context.callerScope)
      if (!person) {
        sharerOnly(context)
      }
      const { ownerOffers } = context.runtime.parts.bots.records
      if (!person) {
        await ownerOffers.end(botId, offerId)
      } else if (ownerOffers.of(botId)?.to === person.accountId) {
        await ownerOffers.decline(botId, offerId)
      }
      return { bot: shownTo(context, person, ownerAskNow(context, botId)) }
    }
  }),
  defineMethod({
    name: 'bots.teamShares.levelsSeen',
    permission: 'workspace',
    share: SHARE_BY_BOT,
    callers: { phone: 'execution-host', teammate: MEMBER_SCOPED },
    params: BotTeamSharesLevelsSeen,
    handler: async ({ botId }, context) => {
      const person = actingShareScopeOf(context.callerScope)
      if (!person) {
        sharerOnly(context)
      }
      const bot = await context.runtime.parts.bots.records.update(botId, ({ shares = [] }) => ({
        shares: withBotLevelsSeen(shares, person?.accountId)
      }))
      return { bot: shownTo(context, person, bot) }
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
