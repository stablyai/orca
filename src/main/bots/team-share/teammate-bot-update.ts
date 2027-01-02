// What a teammate may change of a shared bot through `bots.update`. Every field is named here, so a new
// one is decided before it builds; the other methods that change a bot ask `teammateMayChangeBot` or
// carry FULL_ACCESS_SCOPED.
import { isBotLevelsReleased } from '#shared/bots/sharing/bot-levels-release'
import type { BotUpdateParams } from '#shared/rpc-contract/bots-params'
import { InvalidArgumentError } from '../../runtime/rpc/core'
import {
  teammateMayChangeBot,
  type BotShareCallerScope
} from '../../runtime/rpc/callers/rpc-caller-scope'

type BotUpdates = BotUpdateParams['updates']

/** Who of the teammates changes it: also one whose older Orca only chats with the bot, whoever may change
 *  the bot, or nobody, as it stays the owner's or is a connector's (`bots.connection.set`). */
const TEAMMATES_WHO_CHANGE: Record<keyof BotUpdates, 'chats' | 'settings' | 'owner' | 'connector'> =
  {
    name: 'chats',
    paused: 'chats',
    offerAnswer: 'chats',
    // Ignored from a teammate, without failing the update.
    sidebarOrder: 'chats',
    agent: 'settings',
    setupEdit: 'settings',
    launch: 'settings',
    avatar: 'settings',
    avatarColor: 'settings',
    avatarOutfit: 'settings',
    lookAtEpoch: 'settings',
    lookAtRevision: 'settings',
    lookAround: 'settings',
    tidyUp: 'settings',
    itemsStale: 'settings',
    codeWork: 'settings',
    questions: 'settings',
    members: 'owner',
    addMembers: 'owner',
    removeMember: 'owner',
    removeMembers: 'owner',
    permissionMode: 'owner',
    projectId: 'owner',
    projectSecretGrants: 'owner',
    skillProjects: 'owner',
    notifications: 'owner',
    slackMirror: 'owner',
    systemWakeThrottle: 'owner',
    systemWakeContext: 'owner',
    slack: 'connector',
    slackApps: 'connector',
    linear: 'connector',
    linearWorkspaces: 'connector',
    github: 'connector',
    discordServers: 'connector',
    telegramBots: 'connector',
    larkApps: 'connector'
  }

const REFUSALS = {
  owner:
    'Only the owner changes who can ask this bot, its permissions, its projects and what the owner is notified about.',
  connector: 'Only the owner can change connector bindings through bots.update.',
  settings: 'Update Orca on this computer to change this bot’s settings.'
}

/** Never an agent's own to change. Nor any teammate's before the levels, which took all but these and the
 *  connectors'. */
export const NOT_FOR_AGENTS: readonly (keyof BotUpdates)[] = [
  'members',
  'addMembers',
  'removeMember',
  'removeMembers',
  'permissionMode',
  'projectId',
  'projectSecretGrants',
  'skillProjects',
  'systemWakeThrottle',
  'systemWakeContext'
]

export const NOT_FOR_AGENTS_REFUSAL =
  'Only your owner changes your Who can ask or permissions, in Orca.'

export function refuseTeammateBotUpdate(scope: BotShareCallerScope, updates: BotUpdates): void {
  const released = isBotLevelsReleased()
  if (!released && NOT_FOR_AGENTS.some((field) => updates[field] !== undefined)) {
    throw new InvalidArgumentError(NOT_FOR_AGENTS_REFUSAL)
  }
  const changes = new Set(
    Object.entries(TEAMMATES_WHO_CHANGE).flatMap(([field, who]) =>
      Reflect.get(updates, field) === undefined ? [] : [who]
    )
  )
  const refused = (['owner', 'connector', 'settings'] as const).find(
    (who) =>
      changes.has(who) &&
      (who === 'connector' || released) &&
      !(who === 'settings' && teammateMayChangeBot(scope))
  )
  if (refused) {
    throw new InvalidArgumentError(REFUSALS[refused])
  }
}
