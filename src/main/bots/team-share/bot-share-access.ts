// What the host's share list changes for teammates' access: who is removed loses their devices, and a
// teammate reads the shared bot without the list of whom else it is shared with.
import { nameForMember, ownerNameFor, readsNoAddresses, withNamesFor } from './name-for-bot'
import { isOfAccount } from './teammate-automations'
import type {
  Bot,
  BotDiscordLink,
  BotLarkLink,
  BotLinearLink,
  BotMember,
  BotSlackLink,
  BotTeamsLink,
  BotTelegramLink,
  BotWakeConnectionField
} from '../../../shared/bot-types'
import {
  botShareJoined,
  botShareUsable,
  type BotAccountShare,
  type BotShare
} from '../../../shared/bots/sharing/bot-team-shares'
import {
  botAccountDisplayName,
  botHome,
  botHomeStartedAt,
  type BotHomeOf
} from '../../../shared/bots/chats/bot-home-of'
import { isBotLevelsReleased } from '#shared/bots/sharing/bot-levels-release'
import { botShareOwnLevel, isTeamShareId, type BotTeam } from '#shared/bots/sharing/bot-share-role'
import type { Automation } from '../../../shared/automations/automation-definition'
import type {
  BotShareProvisionedPhone,
  BotShareProvisionPhoneParams
} from '../../../shared/bots/sharing/bot-share-phone'
import type { BotHostUpdates } from '../../../shared/rpc-contract/bots-params'
import {
  teammateMayChangeBot,
  type BotShareCallerScope
} from '../../runtime/rpc/callers/rpc-caller-scope'
import type { BotShareOfferMint } from '../sharing/bot-team-share-deliveries'
import type { AccountPhone } from '../../runtime/rpc/server/pairing/device-entry'
import type { MobilePairingOffer } from '../../runtime/rpc/server/runtime-rpc-pairing-types'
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
  /** The key teammates seal held messages to: this host's pairing E2EE key, null without one. */
  getE2EEPublicKey: () => string | null
  /** A pairing code for a phone signed in to this account, beside the QR on screen. */
  createAccountPhoneOffer: (
    deviceName: string | undefined,
    pass: AccountPhone & { until: number }
  ) => Promise<MobilePairingOffer>
  endAccountPhones: (removedSessionIds?: readonly string[]) => void
  /** The same for these sign-ins' phones of teammates. */
  endTeammatePhones: (sessionIds: readonly string[]) => void
  forgetAccountPhones: (keptAccount: string | null) => void
  discardPendingMobilePairingDevice: (deviceId: string) => void
  /** One of the owner's own paired computers, as known now: not a teammate's, not revoked or unknown. */
  isOwnerDevice: (deviceId: string) => boolean
  /** No pairing or share here has this device any more; false while the saved ones can't be read whole. */
  isPairingGone: (deviceId: string) => boolean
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
  return usableShareOf(bots, grant) !== undefined
}

/** Whether a share device counts: for the share its accept was for alone, whatever its person has by
 *  now. A row from before rows kept that stands on a share by hand. */
export function shareDeviceGranted(
  bots: readonly Pick<Bot, 'id' | 'shares'>[],
  device: { botId: string; accountId: string; acceptedShareId?: string }
): boolean {
  const shareId = usableShareOf(bots, device)?.shareId
  return (
    shareId !== undefined &&
    (device.acceptedShareId ? device.acceptedShareId === shareId : !isTeamShareId(shareId))
  )
}

/** The viewer's own role and whom a Member asks; for full access, the permission new chats start with. */
export type BotShareViewerRole = Pick<
  NonNullable<Bot['shareViewer']>,
  'role' | 'levelsNews' | 'ownerConnects' | 'admins' | 'agentPermission'
>

/** The share list as an Admin reads it: who is on it and how they stand, not their chats or who added them. */
const sharesForAdmin = (bot: Pick<Bot, 'shares'>): BotShare[] =>
  (bot.shares ?? []).map((share) => {
    const { shareId, email, level, addedAt } = share
    const listed = { shareId, email, level, addedAt }
    if (share.kind === 'invite') {
      return { ...listed, kind: share.kind, emailedAt: share.emailedAt }
    }
    const { kind, accountId, name, unemailed, acceptedAt, declinedAt } = share
    return { ...listed, kind, accountId, name, unemailed, acceptedAt, declinedAt }
  })

/** The list, and the Members on it by hand who are in the bot's team as well. */
function peopleForAdmin(
  bot: Pick<Bot, 'shares'>,
  team: BotTeam | undefined
): Pick<NonNullable<Bot['shareViewer']>, 'people' | 'teamHasToo'> {
  const people = sharesForAdmin(bot)
  const inTeam = new Set(team?.people.flatMap(({ accountId, email }) => (email ? accountId : [])))
  return {
    people,
    teamHasToo: people.flatMap((share) =>
      share.kind === 'account' &&
      botShareOwnLevel(share) === 'member' &&
      inTeam.has(share.accountId)
        ? [share.shareId]
        : []
    )
  }
}

function usableShareOf(
  bots: readonly Pick<Bot, 'id' | 'shares'>[],
  { botId, accountId }: { botId: string; accountId: string }
): BotAccountShare | undefined {
  return usableAccountShare(bots.find((entry) => entry.id === botId)?.shares ?? [], accountId)
}

export const usableAccountShare = (
  shares: readonly BotShare[],
  accountId: string
): BotAccountShare | undefined =>
  shares.find(
    (share): share is BotAccountShare =>
      share.kind === 'account' && share.accountId === accountId && botShareUsable(share)
  )

/** The bots a teammate's share connection lists: the shared bot alone, with only what its row, avatar
 *  and chats show, their own Home Chat in the Home slot, and its people by display name (else email),
 *  as the Items filter and People tab show them (`shareViewer`, with the viewer's role); no invites. Its connectors, settings
 *  and the owner's chats stay on this host; the fields a Bot requires read empty, as for a shared
 *  agent whose host hasn't answered yet. */
export function botShareListedBots(
  bots: readonly Bot[],
  scope: Omit<BotShareCallerScope, 'kind'>,
  ownerName: string | null = null,
  viewerRole: BotShareViewerRole = {},
  team?: BotTeam
): Bot[] {
  // Their own Home; on their view of the owner's workspace, his.
  const viewedHome: BotHomeOf = scope.viewsOwnerList ? 'owner' : { accountId: scope.accountId }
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
      codeWork: bot.codeWork,
      questions: bot.questions,
      createdAt: bot.createdAt,
      updatedAt: bot.updatedAt,
      notifications: { needsPermission: false, taskComplete: false, couldNotFinish: false },
      // Their own item marks, never the owner's; an empty map says this host keeps them.
      itemActivityMarks: bot.itemActivityMarksBy?.[scope.accountId] ?? {},
      itemsCleared: bot.itemsClearedBy?.[scope.accountId],
      // Dismissed offer answers only, so a declined card stays declined without exposing owner choices.
      ...(bot.offerAnswers?.some((entry) => entry.dismissed === true)
        ? {
            offerAnswers: bot.offerAnswers
              .filter((entry) => entry.dismissed === true)
              .map((entry) => ({ cardId: entry.cardId, dismissed: true as const }))
          }
        : {}),
      ...botShareConnectorFields(bot),
      ...(readsNoAddresses(scope)
        ? {
            members: bot.members.map((member) => ({
              ...botShareMember(member),
              name: nameForMember(member.name) ?? ''
            })),
            googleAccounts: undefined,
            pluginAccounts: bot.pluginAccounts?.map(({ id, pluginKey, appName, name }) => ({
              id,
              pluginKey,
              appName,
              name: nameForMember(name) ?? undefined
            }))
          }
        : {}),
      ...(teammateMayChangeBot(scope)
        ? botShareSettingsFields(bot)
        : seesSchedules(scope)
          ? botShareSchedules(bot)
          : {}),
      chatSessionId: botHome(bot, viewedHome),
      chatStartedAt: botHomeStartedAt(bot, viewedHome),
      shareViewer: {
        accountId: scope.accountId,
        ...viewerRole,
        ownerName: ownerNameFor(ownerName, scope)?.trim() || null,
        ...(bot.chatSessionId
          ? { ownerHomeSessionId: bot.chatSessionId, ownerHomeStartedAt: bot.chatStartedAt }
          : {}),
        teammates: joinedTeammates(withNamesFor(bot, scope)),
        // By the role as it is now: the scope is from when they connected.
        ...(teammateMayChangeBot(scope) && viewerRole.role === 'admin'
          ? peopleForAdmin(bot, team)
          : {})
      }
    }))
}

/** A Member reads the bot's own schedules; until the levels are released the others pause them too. */
const seesSchedules = (scope: Omit<BotShareCallerScope, 'kind'>): boolean =>
  (scope.member === true || !isBotLevelsReleased()) && !scope.paused && !scope.chatOnly

/** Whether they are on and when they run, without what the owner has it look for. */
const botShareSchedules = (bot: Bot): Pick<Bot, 'lookAround' | 'tidyUp'> => ({
  ...(bot.lookAround ? { lookAround: { ...bot.lookAround, focus: '' } } : {}),
  ...(bot.tidyUp ? { tidyUp: bot.tidyUp } : {})
})

/** The settings a teammate with full access changes, as the owner's page reads them. The owner's own
 *  notices stay theirs. */
const botShareSettingsFields = (bot: Bot) => ({
  launch: bot.launch,
  permissionMode: bot.permissionMode,
  lookAround: bot.lookAround,
  tidyUp: bot.tidyUp,
  itemsStale: bot.itemsStale,
  projectId: bot.projectId,
  projectSecretGrants: bot.projectSecretGrants,
  skillProjects: bot.skillProjects
})

const botShareMember = (member: BotMember): BotMember => ({
  id: member.id,
  name: member.name,
  ...(member.source !== undefined ? { source: member.source } : {}),
  ...(member.workspaceId !== undefined ? { workspaceId: member.workspaceId } : {}),
  ...(member.avatarUrl !== undefined ? { avatarUrl: member.avatarUrl } : {}),
  ...(member.kind !== undefined ? { kind: member.kind } : {})
})

/** Where the agent is connected and who may ask it there, as the owner's Connectors list reads it;
 *  field by field, without the account each link was made under. */
function botShareConnectorFields(bot: Bot): Pick<Bot, 'members' | 'google' | 'googleAccounts'> & {
  // Every key is required, so a new connector's link is decided here or the build fails.
  [Field in BotWakeConnectionField]: Bot[Field]
} {
  const slackLink = (link: BotSlackLink) => ({ appId: link.appId, teamId: link.teamId })
  const linearLink = (link: BotLinearLink) => ({
    workspaceId: link.workspaceId,
    workspaceName: link.workspaceName,
    ...(link.urlKey !== undefined ? { urlKey: link.urlKey } : {})
  })
  const discordLink = (link: BotDiscordLink) => ({
    guildId: link.guildId,
    guildName: link.guildName
  })
  const teamsLink = (link: BotTeamsLink) => ({
    companyId: link.companyId,
    ...(link.domain !== undefined ? { domain: link.domain } : {}),
    state: link.state,
    since: link.since
  })
  // The bot's own handle and tenant, never the personal Telegram or Feishu/Lark account that paired it.
  const telegramLink = (link: BotTelegramLink) => ({
    telegramBotId: link.telegramBotId,
    botUsername: link.botUsername,
    ...(link.botName !== undefined ? { botName: link.botName } : {})
  })
  const larkLink = (link: BotLarkLink) => ({
    appId: link.appId,
    region: link.region,
    ...(link.botName !== undefined ? { botName: link.botName } : {}),
    ...(link.tenantName !== undefined ? { tenantName: link.tenantName } : {})
  })
  return {
    members: bot.members.map(botShareMember),
    slack: bot.slack ? slackLink(bot.slack) : null,
    slackApps: bot.slackApps?.map(slackLink),
    linear: bot.linear ? linearLink(bot.linear) : null,
    linearWorkspaces: bot.linearWorkspaces?.map(linearLink),
    github: bot.github
      ? bot.github.removedInstallationIds
        ? { removedInstallationIds: [...bot.github.removedInstallationIds] }
        : {}
      : null,
    discordServers: bot.discordServers?.map(discordLink),
    teamsCompanies: bot.teamsCompanies?.map(teamsLink),
    telegramBots: bot.telegramBots?.map(telegramLink),
    larkApps: bot.larkApps?.map(larkLink),
    pluginAccounts: bot.pluginAccounts?.map(({ id, pluginKey, appName, name }) => ({
      id,
      pluginKey,
      appName,
      ...(name !== undefined ? { name } : {})
    })),
    ...(bot.google !== undefined ? { google: bot.google } : {}),
    ...(bot.googleAccounts ? { googleAccounts: [...bot.googleAccounts] } : {})
  }
}

type BotShareViewerTeammate = NonNullable<Bot['shareViewer']>['teammates'][number]

/** The teammates a teammate sees: those who joined, by display name (else email; empty when neither
 *  is set), with their Home once opened. A pending invite never reaches them. */
function joinedTeammates(bot: Pick<Bot, 'shares'>): BotShareViewerTeammate[] {
  return (bot.shares ?? []).flatMap((share) =>
    share.kind === 'account' && botShareJoined(share)
      ? [
          {
            accountId: share.accountId,
            name: botAccountDisplayName(share) ?? '',
            joined: true as const,
            ...(share.homeSessionId
              ? { homeSessionId: share.homeSessionId, homeStartedAt: share.homeStartedAt }
              : {})
          }
        ]
      : []
  )
}

/** The running automations made for that teammate on the agent, which their removal pauses. */
function automationsOfTeammate(
  automations: readonly Pick<Automation, 'id' | 'enabled' | 'bot'>[],
  botId: string,
  accountId: string,
  onTeam: boolean
): string[] {
  return automations.flatMap((automation) =>
    automation.enabled &&
    automation.bot?.botId === botId &&
    (automation.bot.home === accountId || isOfAccount(automation.bot, accountId, onTeam))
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
    /** As in `teammateOf`: the team has or had the bot. */
    onTeam: boolean
    /** As `endBotShare`'s. */
    check?: (share: BotShare, shares: readonly BotShare[]) => void
  },
  botId: string,
  shareId: string
): Promise<Bot> {
  let removed: BotShare | undefined
  const bot = await deps.update(botId, (saved) => {
    const shares = saved.shares ?? []
    removed = shares.find((share) => share.shareId === shareId)
    if (removed) {
      deps.check?.(removed, shares)
    }
    return { shares: shares.filter((share) => share !== removed) }
  })
  if (removed?.kind === 'account') {
    const theirs = automationsOfTeammate(
      deps.automations.list(),
      botId,
      removed.accountId,
      deps.onTeam
    )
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
