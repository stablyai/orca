// What a saved edit of a team's bot reads as in that team's audit log: which app, which settings. Never what
// one was set to, nor an app's own names.
import { isDeepStrictEqual } from 'node:util'
import {
  botDiscordServers,
  botLarkApps,
  botLinearWorkspaces,
  botMemberSource,
  botPluginAccounts,
  botSlackApps,
  botTeamsCompanies,
  botTelegramBots,
  type Bot,
  type BotMember
} from '#shared/bot-types'
import { botFallbackMode } from '#shared/bots/bot-fallback-agents'
import { botItemStaleDays } from '#shared/bots/bot-item-groups'
import { botLookAround } from '#shared/bots/look-around/bot-look-around'
import { botTidyUp } from '#shared/bots/soul-memory/bot-tidy-up'
import type { TeamBotApp, TeamBotChange, TeamBotCaller, TeamBotSetting } from './team-bot-changes'

/** Every field is in the list, so a new one doesn't compile until somebody has decided. `app`: in `APPS`.
 *  `no`: kept by Orca itself, the owner's own view, or reported elsewhere. */
const FIELDS: Record<keyof Bot, TeamBotSetting | 'app' | 'no'> = {
  name: 'name',
  agent: 'model',
  launch: 'model',
  // The agents and models it goes on with; the server takes no setting name it does not know.
  fallbackMode: 'model',
  fallbackAgents: 'model',
  fallbackEntries: 'model',
  paused: 'paused',
  permissionMode: 'permissions',
  members: 'who_can_ask',
  projectId: 'project',
  projectSecretGrants: 'project_secrets',
  skillProjects: 'skills',
  hostMcpServers: 'computer_tools',
  googleAccounts: 'google_accounts',
  slackMirror: 'slack_posts',
  lookAround: 'look_around',
  tidyUp: 'tidy_up',
  itemsStale: 'items',
  codeWork: 'how_it_works',
  questions: 'how_it_works',
  slack: 'app',
  slackApps: 'app',
  linear: 'app',
  linearWorkspaces: 'app',
  github: 'app',
  discordServers: 'app',
  teamsCompanies: 'app',
  telegramBots: 'app',
  larkApps: 'app',
  pluginAccounts: 'app',
  google: 'app',
  shares: 'no',
  // A picture is also set where no edit is saved, so some of its changes would be missing.
  avatar: 'no',
  avatarColor: 'no',
  avatarOutfit: 'no',
  generatedOverMascot: 'no',
  avatarRevision: 'no',
  avatarRevisionEpoch: 'no',
  notifications: 'no',
  sidebarOrder: 'no',
  id: 'no',
  hostId: 'no',
  folder: 'no',
  folderWorkspaceId: 'no',
  deleting: 'no',
  homePermissionFollowed: 'no',
  launchRevision: 'no',
  fallbackHolds: 'no',
  lastFallback: 'no',
  slackPending: 'no',
  slackRemoved: 'no',
  projectByTeammate: 'no',
  chatSessionId: 'no',
  chatStartedAt: 'no',
  chatAgent: 'no',
  workChoiceDefaults: 'no',
  itemsSeen: 'no',
  itemsCleared: 'no',
  itemsSeenBy: 'no',
  itemsClearedBy: 'no',
  itemActivityMarks: 'no',
  itemActivityMarksBy: 'no',
  shareViewer: 'no',
  firstRun: 'no',
  remoteOfferKickoff: 'no',
  acceptedOffers: 'no',
  offerAnswers: 'no',
  handedPairedWorkspaces: 'no',
  cancelledWaits: 'no',
  importedFrom: 'no',
  sharedFrom: 'no',
  templateId: 'no',
  createdAt: 'no',
  updatedAt: 'no'
}

// A company is a row from the start of its setup, and stays one while its app is broken.
const IN_TEAMS: ReadonlySet<string> = new Set(['installed', 'broken', 'unknown'])

/** Each app's connections, by what tells them apart. */
const APPS: Record<Exclude<TeamBotApp, 'github'>, (bot: Bot) => string[]> = {
  slack: (bot) => botSlackApps(bot).map(({ teamId, appId }) => `${teamId} ${appId}`),
  linear: (bot) => botLinearWorkspaces(bot).map(({ workspaceId }) => workspaceId),
  discord: (bot) => botDiscordServers(bot).map(({ guildId }) => guildId),
  teams: (bot) =>
    botTeamsCompanies(bot).flatMap(({ companyId, state }) =>
      IN_TEAMS.has(state) ? [companyId] : []
    ),
  telegram: (bot) => botTelegramBots(bot).map(({ telegramBotId }) => telegramBotId),
  lark: (bot) => botLarkApps(bot).map(({ appId }) => appId),
  plugin: (bot) => botPluginAccounts(bot).map(({ id }) => id),
  google: (bot) => (bot.google ? ['google'] : [])
}

// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only for the two tables above, which have no other keys.
const keysOf = <K extends string>(table: Record<K, unknown>): K[] => Object.keys(table) as K[]

const notIn = (from: readonly string[], ids: readonly string[]): string[] =>
  from.filter((id) => !ids.includes(id))

const removedOrgs = ({ github }: Bot): readonly string[] => github?.removedInstallationIds ?? []

function appChanges(before: Bot, after: Bot, by: TeamBotCaller): TeamBotChange[] {
  const lines = (app: TeamBotApp, had: readonly string[], has: readonly string[]) => [
    ...notIn(has, had).map(() => ({ action: 'app_connected' as const, ...by, app })),
    ...notIn(had, has).map(() => ({ action: 'app_removed' as const, ...by, app }))
  ]
  return [
    ...keysOf(APPS).flatMap((app) => lines(app, APPS[app](before), APPS[app](after))),
    // GitHub names the orgs it is not in.
    ...(before.github && after.github
      ? lines('github', removedOrgs(after), removedOrgs(before))
      : lines('github', before.github ? ['github'] : [], after.github ? ['github'] : []))
  ]
}

/** Whether the bot has this workspace of an app before and after. */
function keepsWorkspace(app: string, workspaceId: string, before: Bot, after: Bot): boolean {
  if (app === 'github') {
    return [before, after].every((bot) => bot.github && !removedOrgs(bot).includes(workspaceId))
  }
  const key = keysOf(APPS).find((one) => one === app)
  const ids = key ? APPS[key] : () => []
  const has = ids(after)
  return ids(before).some((id) => id.split(' ')[0] === workspaceId && has.includes(id))
}

/** Whether the same people may ask: one saved before workspaces is the same once it has one. */
function samePeople(a: readonly BotMember[], b: readonly BotMember[]): boolean {
  const isIn = (member: BotMember, list: readonly BotMember[]) =>
    list.some(
      (other) =>
        other.id === member.id &&
        botMemberSource(other) === botMemberSource(member) &&
        (other.workspaceId === member.workspaceId || !other.workspaceId || !member.workspaceId)
    )
  return a.every((member) => isIn(member, b)) && b.every((member) => isIn(member, a))
}

/** The field as it counts: unset is its default, and when it was set is no setting. */
function settingOf(bot: Bot, field: keyof Bot): unknown {
  if (field === 'lookAround') {
    return { ...botLookAround(bot), since: undefined }
  }
  if (field === 'tidyUp') {
    return { ...botTidyUp(bot), since: undefined, atSince: undefined }
  }
  if (field === 'fallbackMode') {
    return botFallbackMode(bot)
  }
  if (field === 'itemsStale') {
    return botItemStaleDays(bot.itemsStale)
  }
  const value = bot[field]
  if (field === 'googleAccounts') {
    // Unset is every account, and an empty list none.
    return value
  }
  return value === undefined || value === false || (Array.isArray(value) && value.length === 0)
    ? field === 'slackMirror' && value === undefined
      ? true
      : null
    : value
}

export function botRecordChanges(before: Bot, after: Bot, by: TeamBotCaller): TeamBotChange[] {
  const apps = appChanges(before, after, by)
  const settings = new Set<TeamBotSetting>()
  for (const field of keysOf(FIELDS)) {
    const setting = FIELDS[field]
    if (setting === 'app' || setting === 'no') {
      continue
    }
    if (setting === 'who_can_ask') {
      // An app's people come and go with it, those of a workspace it keeps do not.
      const beside = ({ members }: Bot) =>
        members.filter((member) => {
          const source = botMemberSource(member)
          return (
            !apps.some(({ app }) => app === source) ||
            keepsWorkspace(source, member.workspaceId ?? '', before, after)
          )
        })
      if (!samePeople(beside(before), beside(after))) {
        settings.add(setting)
      }
    } else if (!isDeepStrictEqual(settingOf(before, field), settingOf(after, field))) {
      settings.add(setting === 'paused' && !after.paused ? 'resumed' : setting)
    }
  }
  // Which accounts go with turning Google on or off.
  if (apps.some(({ app }) => app === 'google')) {
    settings.delete('google_accounts')
  }
  return settings.size > 0
    ? [...apps, { action: 'settings_changed', ...by, settings: [...settings] }]
    : apps
}
