// A place is the bot home a connector start runs in; its id names the bot with no lookup.
import { teamSharingOn } from '../bots/team-share/team-sharing-switch'
import { z } from 'zod'
import { lazyZodSchema } from '#shared/schema/lazy-zod-schema'
import {
  CONNECTOR_CLIENT_LIMITS,
  type ConnectorBot,
  type ConnectorCloudFeature,
  type ConnectorBotWorkspace
} from '#shared/connectors/connector-cloud-contract'
import {
  botDiscordServers,
  botLinearWorkspaces,
  botMembersFrom,
  botSlackApps,
  discordMembersOf,
  gitHubMembersOf,
  linearMembersOf,
  slackMembersOf,
  botTeamsCompanies,
  teamsMembersOf,
  type Bot,
  type BotMember
} from '#shared/bot-types'
import {
  DISCORD_MEMBER_PATTERN,
  DISCORD_SNOWFLAKE_PATTERN,
  DISCORD_WORKSPACE
} from '#shared/connector-bot-discord-contract'
import { GITHUB_ID_PATTERN } from '#shared/connector-bot-github-contract'
import { TEAMS_ID_PATTERN } from '#shared/connector-bot-teams-contract'
import { CONNECTOR_CLOUD_TEAMS_FEATURE } from '#shared/connector-cloud-features'
import type { ExternalConversationBot } from '#shared/connectors/external-conversation-link'
import { BOT_MAX_SHARES, botShareUsable, type BotShare } from '#shared/bots/sharing/bot-team-shares'
import { ConnectorBotShareSchema, type ConnectorBotShare } from '#shared/connector-share-contract'
import type { AgentCard } from '#shared/bots/sharing/agent-card-contract'
import { botInvitedShares } from '#shared/bots/sharing/bot-view-only-shares'
import { viewOnlyText } from '#shared/bots/sharing/bot-view-only-text'
import { agentCardOf } from '#shared/bots/shared-with-me/shared-agent-card'
import type { RuntimeStore } from '../runtime/construction/runtime-store-contract'

const Place = lazyZodSchema(() => z.tuple([z.enum(['bot', 'bot-chat']), z.string().min(1)]))
type Place = z.infer<typeof Place>

export type ConnectorPlacesStore = Pick<RuntimeStore, 'getBots'>

function decodePlace(placeId: string): Place | null {
  try {
    const parsed = Place.safeParse(JSON.parse(Buffer.from(placeId, 'base64url').toString('utf8')))
    return parsed.success ? parsed.data : null
  } catch {
    return null
  }
}

/** The bot home a start's place names; null for any other place. */
export function placeLaunchTarget(placeId: string): ExternalConversationBot | null {
  const place = decodePlace(placeId)
  return place ? { kind: place[0], botId: place[1] } : null
}

// Ids JSON writes byte for byte, so the bots' share of a hello stays within its cap.
const PLAIN_ID = /^[\w.:-]+$/

// Room a hello keeps for everything but its bots and triggers (capabilities, host name…).
const HELLO_ENVELOPE_RESERVE_BYTES = 8 * 1024
// Room kept for triggers: maxHelloTriggers rules with every field at its cap, in plain text, fit in it.
const HELLO_TRIGGERS_RESERVE_BYTES = 256 * 1024
/** Each bot's share of a hello or bot page, so maxHelloBots of them fit beside the rest. */
export const BOT_HELLO_BUDGET_BYTES = Math.floor(
  (CONNECTOR_CLIENT_LIMITS.maxRequestBytes -
    HELLO_ENVELOPE_RESERVE_BYTES -
    HELLO_TRIGGERS_RESERVE_BYTES) /
    CONNECTOR_CLIENT_LIMITS.maxHelloBots
)

// Each as the contract reads it, at most its maxBotShares, so one bad record never voids the hello.
// Absent when there are none, which the cloud reads as not shared.
function sharedWith(shares: readonly BotShare[] | undefined): { sharedWith?: ConnectorBotShare[] } {
  // Off, the cloud hears of no share, and keeps the ones it has as they are.
  if (!teamSharingOn()) {
    return {}
  }
  const people = (shares ?? [])
    // A declined share is not shared: the cloud hears nothing of it.
    .filter((share) => share.kind !== 'account' || botShareUsable(share))
    .map((share) =>
      share.kind === 'account'
        ? { shareId: share.shareId, accountId: share.accountId }
        : { shareId: share.shareId, email: share.email }
    )
    .filter((share) => ConnectorBotShareSchema.safeParse(share).success)
    .slice(0, BOT_MAX_SHARES)
  return people.length > 0 ? { sharedWith: people } : {}
}

// Only beside people, View only ones too: a bot left with none may end the connection, and the cloud
// would keep the team.
function everyoneField(bot: Bot, orgId: string | undefined): { sharedWithEveryoneOf?: string } {
  return orgId && sharedWith(botInvitedShares(bot)).sharedWith
    ? { sharedWithEveryoneOf: orgId }
    : {}
}

// Only a shared bot's, so none while sharing is off.
function purposeField(botPurpose: string | undefined): { botPurpose?: string } {
  return botPurpose && teamSharingOn() ? { botPurpose } : {}
}

// Only an agent the hello lists as shared: nobody else is shown it. The card is one for everyone, so
// with view-only people on it, its services wait until their page shows them too.
function cardField(bot: Bot, google: boolean): { agentCard?: AgentCard } {
  if (!sharedWith(botInvitedShares(bot)).sharedWith) {
    return {}
  }
  const card: AgentCard = agentCardOf(bot, google) ?? {}
  const { services, ...picture } = card
  const hidden = Boolean(bot.viewOnlyShares?.length) && bot.sharePage?.access !== true
  const agentCard: AgentCard = { ...picture, ...(services && !hidden ? { services } : {}) }
  return Object.keys(agentCard).length > 0 ? { agentCard } : {}
}

const DROPPABLE_SOURCES: ReadonlySet<string | undefined> = new Set(['teams', 'discord', 'github'])

/** Drops trailing Teams, then Discord and GitHub rows when an entry exceeds its hello byte budget. */
function withinBotBudget(bot: ConnectorBot): ConnectorBot {
  const workspaces = [...(bot.sharedAppWorkspaces ?? [])]
  while (
    DROPPABLE_SOURCES.has(workspaces.at(-1)?.source) &&
    Buffer.byteLength(JSON.stringify({ ...bot, sharedAppWorkspaces: workspaces })) >
      BOT_HELLO_BUDGET_BYTES
  ) {
    workspaces.pop()
  }
  return { ...bot, sharedAppWorkspaces: workspaces }
}

/**
 * The bots on this machine as a hello lists them, cut to the contract's caps so one never voids the hello.
 * A bot on GitHub is there in each of the account's installations but those its owner removed.
 * Slack rows carry Who can ask per workspace; an older cloud keeps them unread and uses `members`.
 */
export function connectorBots(
  store: ConnectorPlacesStore,
  botsEnabled = true,
  gitHubInstallationIds: readonly string[] = [],
  /** What the cloud's last hello answer listed; null before one. */
  cloudFeatures: ReadonlySet<string> | null = null,
  /** A shared bot's purpose (`ConnectorBotPurposes`); absent, none goes. */
  purposeOf: (bot: Pick<Bot, 'id' | 'viewOnlyShares'>) => string | undefined = () => undefined,
  /** Whether a shared bot's Google works (`ConnectorBotGoogle`); absent, its card names none. */
  googleWorks: (botId: string) => boolean = () => false,
  /** The team a bot is shared with everyone of; absent when it isn't, or that can't be read. */
  everyoneOf: (botId: string) => string | undefined = () => undefined
): ConnectorBot[] {
  const {
    maxHelloBots,
    maxBotPages,
    maxBotIdLength,
    maxBotMembers,
    maxBotMemberIdLength,
    maxBotWorkspaceMemberIdLength,
    maxBotWorkspaceMembers,
    maxBotHandleLength,
    maxBotWorkspaces,
    maxBotSlackWorkspaces,
    maxBotTeamsCompanies
  } = CONNECTOR_CLIENT_LIMITS
  // A cloud with `slack.teams` reads Slack rows beside the others, each as large as the Slack list.
  // Before the first answer they keep an older cloud's caps, so the hello always lands. A cloud
  // that answered without it never reads them, so it gets none.
  const slackTeams = cloudFeatures?.has('slack.teams' satisfies ConnectorCloudFeature) === true
  const sendSlack = cloudFeatures === null || slackTeams
  // Before the first answer too: only an account Teams was switched on for has a company, and without
  // its row the cloud would answer the owner alone there. A cloud from before Teams skips the rows.
  const sendTeams = cloudFeatures?.has(CONNECTOR_CLOUD_TEAMS_FEATURE) ?? true
  const plain = (id: string, max: number): boolean => id.length <= max && PLAIN_ID.test(id)
  const memberIds = (members: BotMember[], maxLength: number, maxCount: number): string[] =>
    members
      .map((member) => member.id)
      .filter((id) => plain(id, maxLength))
      .slice(0, maxCount)
  // GitHub ids are numbers, so they never grow a hello past the digits counted here.
  const gitHubWorkspaces = (
    members: readonly BotMember[],
    installationIds: readonly string[]
  ): ConnectorBotWorkspace[] => {
    const people = (installationId: string): string[] =>
      gitHubMembersOf(members, installationId)
        .map((member) => member.id)
        .filter((id) => GITHUB_ID_PATTERN.test(id))
        .slice(0, maxBotWorkspaceMembers)
    return installationIds
      .filter((id) => GITHUB_ID_PATTERN.test(id))
      .map((workspaceId) => ({
        source: 'github' as const,
        workspaceId,
        members: people(workspaceId)
      }))
  }
  // Put the DM row first among Discord rows (after Linear and GitHub in the 8-row cap); roles (&<roleId>) bypass PLAIN_ID.
  const discordWorkspaces = (bot: Bot): ConnectorBotWorkspace[] => {
    const seen = new Set<string>()
    const servers = botDiscordServers(bot).filter((server) => {
      if (!DISCORD_SNOWFLAKE_PATTERN.test(server.guildId) || seen.has(server.guildId)) {
        return false
      }
      seen.add(server.guildId)
      return true
    })
    if (servers.length === 0) {
      return []
    }
    return [
      { source: 'discord' as const, workspaceId: DISCORD_WORKSPACE, members: [] },
      ...servers.map((server) => ({
        source: 'discord' as const,
        workspaceId: server.guildId,
        members: discordMembersOf(bot.members, server.guildId)
          .map((member) => member.id)
          .filter(
            (id) =>
              id.length <= maxBotWorkspaceMemberIdLength &&
              DISCORD_MEMBER_PATTERN.test(id) &&
              id !== `&${server.guildId}`
          )
          .slice(0, maxBotWorkspaceMembers)
      }))
    ]
  }
  // First and never dropped: a cloud with rows reads a workspace without one as the owner's alone.
  const slackWorkspaces = (bot: Bot): ConnectorBotWorkspace[] => {
    if (!sendSlack) {
      return []
    }
    const cap = slackTeams ? maxBotMembers : maxBotWorkspaceMembers
    return botSlackApps(bot)
      .filter((app) => plain(app.teamId, maxBotIdLength))
      .slice(0, slackTeams ? maxBotSlackWorkspaces : maxBotWorkspaces)
      .map((app) => {
        const people = memberIds(
          slackMembersOf(bot, app.teamId),
          maxBotWorkspaceMemberIdLength,
          Number.POSITIVE_INFINITY
        )
        if (people.length > cap) {
          console.warn(
            `[connector] Slack Who can ask for one workspace was cut to ${cap} until the cloud answers`
          )
        }
        return { source: 'slack' as const, workspaceId: app.teamId, members: people.slice(0, cap) }
      })
  }
  // Counted apart from the other rows; together they hold at most maxBotMembers people.
  const teamsCompanies = (bot: Bot): ConnectorBotWorkspace[] => {
    let room: number = maxBotMembers
    const saved = sendTeams ? botTeamsCompanies(bot) : []
    return [...new Set(saved.map((company) => company.companyId))]
      .slice(0, maxBotTeamsCompanies)
      .map((workspaceId) => {
        const members = teamsMembersOf(bot.members, workspaceId)
          .map((member) => member.id)
          .filter((id) => TEAMS_ID_PATTERN.test(id))
          .slice(0, room)
        room -= members.length
        return { source: 'teams' as const, workspaceId, members }
      })
  }
  // An older cloud counts every row against one cap; a cloud with `slack.teams` counts Slack apart.
  const withSlackFirst = (
    slack: ConnectorBotWorkspace[],
    others: ConnectorBotWorkspace[]
  ): ConnectorBotWorkspace[] =>
    slackTeams
      ? [...slack, ...others.slice(0, maxBotWorkspaces)]
      : [...slack, ...others].slice(0, maxBotWorkspaces)
  // Every bot a cloud's pages take; the hello picks an older cloud's first maxHelloBots.
  return store
    .getBots()
    .filter((bot) => plain(bot.id, maxBotIdLength))
    .slice(0, maxHelloBots * maxBotPages)
    .map((bot) => ({
      id: bot.id,
      // Cleaned before the cut, which can leave part of an address no pattern knows.
      name: displayText(bot.viewOnlyShares?.length ? viewOnlyText(bot.name) : bot.name),
      agent: bot.agent,
      // The cloud reads these as Slack user ids; another source's people go in their workspace below.
      members: memberIds(botMembersFrom(bot.members, 'slack'), maxBotMemberIdLength, maxBotMembers),
      // Bots off reads as every bot paused: the cloud keeps the bot, so a running turn's Stop still arrives.
      paused: bot.paused || !botsEnabled,
      ...(plain(bot.folder, maxBotHandleLength) ? { handle: bot.folder } : {}),
      sharedAppWorkspaces: [
        ...withSlackFirst(slackWorkspaces(bot), [
          ...botLinearWorkspaces(bot)
            .filter((linear) => plain(linear.workspaceId, maxBotIdLength))
            .map((linear) => ({
              source: 'linear' as const,
              workspaceId: linear.workspaceId,
              members: memberIds(
                linearMembersOf(bot.members, linear.workspaceId),
                maxBotWorkspaceMemberIdLength,
                maxBotWorkspaceMembers
              )
            })),
          ...(bot.github
            ? gitHubWorkspaces(
                bot.members,
                gitHubInstallationIds.filter(
                  (id) => !bot.github?.removedInstallationIds?.includes(id)
                )
              )
            : []),
          ...discordWorkspaces(bot)
        ]),
        ...teamsCompanies(bot)
      ],
      ...sharedWith(botInvitedShares(bot)),
      ...everyoneField(bot, everyoneOf(bot.id)),
      ...purposeField(purposeOf(bot)),
      ...cardField(bot, googleWorks(bot.id))
    }))
    .map(withinBotBudget)
}

/** At most the contract's display length, never splitting a surrogate pair. */
export function displayText(text: string): string {
  const max = CONNECTOR_CLIENT_LIMITS.maxDisplayTextLength
  if (text.length <= max) {
    return text
  }
  const cut = text.slice(0, max)
  return /[\uD800-\uDBFF]$/.test(cut) ? cut.slice(0, -1) : cut
}
