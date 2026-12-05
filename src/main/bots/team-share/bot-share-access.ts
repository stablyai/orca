// What the host's share list changes for teammates' access: who is removed loses their devices, and a
// teammate reads the shared bot without the list of whom else it is shared with.
import type { Bot, BotLinearLink, BotSlackLink } from '../../../shared/bot-types'
import { botShareUsable, type BotShare } from '../../../shared/bots/bot-team-shares'
import { botHome } from '../../../shared/bots/bot-home-of'
import type { Automation } from '../../../shared/automations/automation-definition'
import type {
  BotShareProvisionedPhone,
  BotShareProvisionPhoneParams
} from '../../../shared/bots/bot-share-phone'
import type { BotHostUpdates } from '../../../shared/rpc-contract/bots-params'
import type { BotShareCallerScope } from '../../runtime/rpc/callers/rpc-caller-scope'
import type { BotShareOfferMint } from '../bot-team-share-deliveries'
import type {
  ConnectorDelivery,
  ConnectorDeliveryResult
} from '../../../shared/connectors/connector-cloud-contract'

/** The RPC server's teammate devices; null until it starts, and on a host without one. */
export type BotShareDevices = {
  mintBotShareOffer: BotShareOfferMint
  /** One teammate's devices with `accountId`, else every device on the bot; false if not all ended. */
  revokeBotShareDevices: (botId: string, accountId?: string) => Promise<boolean>
  /** A key for a teammate's phone, asked for by their computer's share device `parentDeviceId`. */
  provisionBotSharePhone: (
    parentDeviceId: string,
    params: BotShareProvisionPhoneParams
  ) => Promise<BotShareProvisionedPhone>
  /** Ends a phone `parentDeviceId` asked for; false when it isn't one of that computer's. */
  revokeBotSharePhone: (parentDeviceId: string, deviceId: string) => Promise<boolean>
  /** Rewrites each device row's name (kept only for older builds) after a share's name changed. */
  syncBotShareDeviceNames: () => Promise<void>
  /** The key teammates seal held messages to: this host's pairing E2EE key, null without one. */
  getE2EEPublicKey: () => string | null
  /** One of the owner's own paired computers, as known now: not a teammate's, not revoked or unknown. */
  isOwnerDevice: (deviceId: string) => boolean
  /** The share a teammate's device (their desktop or its phone) calls as, by the scope admission
   *  stamps on it; null for anyone else's. */
  teammateOfDevice: (deviceId: string) => { botId: string; accountId: string } | null
  /** Each bot's teammates (accounts) with a share device on it. */
  reachedAccounts: () => ReadonlyMap<string, ReadonlySet<string>>
  deliverBotShareHeldMessage: (
    delivery: Extract<ConnectorDelivery, { kind: 'share_send' }>
  ) => Promise<ConnectorDeliveryResult>
}

/** Whether the bot is still shared with the account: every teammate device stands on this alone. */
export function botSharedWithAccount(
  bots: readonly Pick<Bot, 'id' | 'shares'>[],
  grant: { botId: string; accountId: string }
): boolean {
  const bot = bots.find((entry) => entry.id === grant.botId)
  return (
    bot?.shares?.some(
      (share) =>
        share.kind === 'account' && share.accountId === grant.accountId && botShareUsable(share)
    ) ?? false
  )
}

/** One person's read cursor and item marks on the bot: the owner's (null), or a teammate's by account. */
function readStateOf(
  bot: Bot,
  account: string | null
): Pick<Bot, 'itemsSeen' | 'itemActivityMarks'> {
  const seen = account === null ? bot.itemsSeen : bot.itemsSeenBy?.[account]
  return {
    ...(seen === undefined ? {} : { itemsSeen: seen }),
    itemActivityMarks:
      (account === null ? bot.itemActivityMarks : bot.itemActivityMarksBy?.[account]) ?? {}
  }
}

/** The bots a teammate's share connection lists: the shared bot alone, with only what its row, avatar
 *  and chats show, their own Home Chat in the Home slot, and its people by name, as the Items filter
 *  and People tab show them (`shareViewer`); no one's email or invite. Its connectors, settings and the owner's chats stay on this host; the fields a Bot
 *  requires read empty, as for a shared agent whose host hasn't answered yet. */
export function botShareListedBots(
  bots: readonly Bot[],
  scope: Pick<BotShareCallerScope, 'botId' | 'accountId' | 'viewsOwnerList' | 'viewedBy'>,
  ownerName: string | null = null
): Bot[] {
  // Read state is the acting person's, as their read-state calls edit it: a view of this teammate's
  // workspace acts as its viewer (the owner, or another teammate), never as the teammate viewed.
  const acting = scope.viewedBy === 'owner' ? null : (scope.viewedBy?.accountId ?? scope.accountId)
  return bots
    .filter((bot) => bot.id === scope.botId)
    .map((bot) => ({
      id: bot.id,
      name: bot.name,
      hostId: bot.hostId,
      folder: bot.folder,
      folderWorkspaceId: bot.folderWorkspaceId,
      agent: bot.agent,
      avatar: bot.avatar,
      avatarColor: bot.avatarColor,
      avatarOutfit: bot.avatarOutfit,
      generatedOverMascot: bot.generatedOverMascot,
      avatarRevision: bot.avatarRevision,
      avatarRevisionEpoch: bot.avatarRevisionEpoch,
      paused: bot.paused,
      createdAt: bot.createdAt,
      updatedAt: bot.updatedAt,
      notifications: { needsPermission: false, taskComplete: false, couldNotFinish: false },
      // The acting person's own cursor and item marks; an empty map says this host keeps marks.
      ...readStateOf(bot, acting),
      // Dismissed offer answers only, so a declined card stays declined without exposing owner choices.
      ...(bot.offerAnswers?.some((entry) => entry.dismissed === true)
        ? {
            offerAnswers: bot.offerAnswers
              .filter((entry) => entry.dismissed === true)
              .map((entry) => ({ cardId: entry.cardId, dismissed: true as const }))
          }
        : {}),
      ...botShareConnectorFields(bot),
      // Their own Home; on their view of the owner's workspace, his.
      chatSessionId: botHome(bot, scope.viewsOwnerList ? 'owner' : { accountId: scope.accountId }),
      shareViewer: {
        accountId: scope.accountId,
        ownerName,
        ...(bot.chatSessionId ? { ownerHomeSessionId: bot.chatSessionId } : {}),
        teammates: joinedTeammates(bot)
      }
    }))
}

/** Where the agent is connected and who may ask it there, as the owner's Connectors list reads it;
 *  field by field, without the account each link was made under. */
function botShareConnectorFields(
  bot: Bot
): Pick<
  Bot,
  | 'members'
  | 'slack'
  | 'slackApps'
  | 'linear'
  | 'linearWorkspaces'
  | 'github'
  | 'google'
  | 'googleAccounts'
> {
  const slackLink = (link: BotSlackLink) => ({ appId: link.appId, teamId: link.teamId })
  const linearLink = (link: BotLinearLink) => ({
    workspaceId: link.workspaceId,
    workspaceName: link.workspaceName,
    ...(link.urlKey !== undefined ? { urlKey: link.urlKey } : {})
  })
  return {
    members: bot.members.map((member) => ({
      id: member.id,
      name: member.name,
      ...(member.source !== undefined ? { source: member.source } : {}),
      ...(member.workspaceId !== undefined ? { workspaceId: member.workspaceId } : {}),
      ...(member.avatarUrl !== undefined ? { avatarUrl: member.avatarUrl } : {}),
      ...(member.kind !== undefined ? { kind: member.kind } : {})
    })),
    slack: bot.slack ? slackLink(bot.slack) : null,
    ...(bot.slackApps ? { slackApps: bot.slackApps.map(slackLink) } : {}),
    linear: bot.linear ? linearLink(bot.linear) : null,
    ...(bot.linearWorkspaces ? { linearWorkspaces: bot.linearWorkspaces.map(linearLink) } : {}),
    github: bot.github
      ? bot.github.removedInstallationIds
        ? { removedInstallationIds: [...bot.github.removedInstallationIds] }
        : {}
      : null,
    ...(bot.google !== undefined ? { google: bot.google } : {}),
    ...(bot.googleAccounts ? { googleAccounts: [...bot.googleAccounts] } : {})
  }
}

type BotShareViewerTeammate = NonNullable<Bot['shareViewer']>['teammates'][number]

/** The teammates a teammate sees: those who joined, by the name their row gives (never an email;
 *  empty when it gives none), with their Home once opened. A pending invite never reaches them. */
function joinedTeammates(bot: Pick<Bot, 'shares'>): BotShareViewerTeammate[] {
  return (bot.shares ?? []).flatMap((share) =>
    share.kind === 'account' && botShareUsable(share) && share.acceptedAt !== undefined
      ? [
          {
            accountId: share.accountId,
            name: share.name ?? '',
            joined: true as const,
            ...(share.homeSessionId ? { homeSessionId: share.homeSessionId } : {})
          }
        ]
      : []
  )
}

/** The running automations made for that teammate on the agent, which their removal pauses. */
export function automationsOfTeammate(
  automations: readonly Pick<Automation, 'id' | 'enabled' | 'bot'>[],
  botId: string,
  accountId: string
): string[] {
  return automations.flatMap((automation) =>
    automation.enabled && automation.bot?.botId === botId && automation.bot.home === accountId
      ? [automation.id]
      : []
  )
}

/** Takes the share off the list, pauses the automations made for that teammate (kept, for the owner
 *  to resume or delete), then ends their devices on the agent at once. Their chats stay. */
export async function removeBotShare(
  deps: {
    update: (
      botId: string,
      edit: (saved: Pick<Bot, 'shares'>) => Pick<BotHostUpdates, 'shares'>
    ) => Promise<Bot>
    devices: Pick<BotShareDevices, 'revokeBotShareDevices'> | null
    automations: {
      list: () => readonly Pick<Automation, 'id' | 'enabled' | 'bot'>[]
      pause: (ids: readonly string[]) => Promise<void>
    }
  },
  botId: string,
  shareId: string
): Promise<Bot> {
  let removed: BotShare | undefined
  const bot = await deps.update(botId, (saved) => {
    removed = saved.shares?.find((share) => share.shareId === shareId)
    return { shares: (saved.shares ?? []).filter((share) => share !== removed) }
  })
  if (removed?.kind === 'account') {
    const theirs = automationsOfTeammate(deps.automations.list(), botId, removed.accountId)
    if (theirs.length > 0) {
      await deps.automations.pause(theirs)
    }
  }
  // An invite never reached a device; an account keeps no other share on the bot (one per account).
  if (removed?.kind === 'account' && deps.devices) {
    const ended = await deps.devices.revokeBotShareDevices(botId, removed.accountId)
    if (!ended) {
      console.warn('[bots] a removed teammate’s devices are not all disconnected yet', { botId })
    }
  }
  return bot
}

/** A deleted bot's teammates lose every device on it; a failure is logged, never thrown at the delete. */
export async function revokeDeletedBotShareDevices(
  devices: BotShareDevices | null,
  botId: string
): Promise<void> {
  try {
    if (devices && !(await devices.revokeBotShareDevices(botId))) {
      console.warn('[bots] a deleted bot’s teammate devices are not all disconnected yet', {
        botId
      })
    }
  } catch (error) {
    console.warn('[bots] could not disconnect a deleted bot’s teammate devices', { botId, error })
  }
}
