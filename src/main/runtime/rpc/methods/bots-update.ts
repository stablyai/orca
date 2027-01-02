// `bots.update`: the owner-only fields refused to anyone else, then the update and what follows it.
import { isBotLevelsReleased } from '#shared/bots/sharing/bot-levels-release'
import { BOT_WORK_CHOICES_REFUSAL } from '#shared/bots/settings/bot-work-choices'
import { ownersRequestOnly } from './bots/access/owner-turn'
import type { BotUpdateParams } from '../../../../shared/rpc-contract/bots-params'
import { ownerOnly } from './bots/access/caller-gates'
import { withoutOlderAppPeople } from './bots/connectors/older-app-disconnect'
import { prepareBotAgentSetupUpdate } from '../../../bots/settings/bot-agent-setup-validation'
import { createBotUpdateSwitchTracker } from '../../../telemetry/bot-outcomes'
import { isAgentRpcCaller } from '../callers/rpc-caller-identity'
import { changedBotAnswer } from '../../../bots/team-share/bot-share-scoped-view'
import { dropUnreadBotRequests } from './orchestration/messaging/bot-request-outcome'
import { stopPausedBot } from '../../../bots/chats/bot-pause-stop'
import { releaseHeldBotMail } from '../../../bots/chats/bot-paused-mail'
import { InvalidArgumentError, type RpcContext } from '../core'
import { botShareScopeOf } from '../../../bots/team-share/bot-share-chats'
import {
  choosesOfferedProjects,
  teammateProjectChoices
} from '../../../bots/workspaces/bot-project-choices'
import {
  NOT_FOR_AGENTS,
  NOT_FOR_AGENTS_REFUSAL,
  refuseTeammateBotUpdate
} from '../../../bots/team-share/teammate-bot-update'
import { syncBotHomePermission } from '../../../bots/workspaces/bot-home-permission-sync'
import { relinkBotSkills } from '../../../bots/skills/bot-skill-projects'
import {
  getBotProjectDisabledSkills,
  mergeBotEffectiveSkillRepoIds
} from '../../../bots/workspaces/bot-project-runtime-env'
import { linkBotOwnSkills } from '../../../bots/skills/bot-own-skills'
import { botHomeFolder } from '../../../bots/workspaces/bot-home'
import { advanceBotToolsEpoch } from '../../../bots/tools/bot-tools-revision'
import { botToolRelay } from '../../../bots/tool-relay/bot-tool-relay'
import { botUpdateChangeOriginOf } from '../callers/rpc-change-origin'
import { syncBotLaunchOptions } from '../../../bots/chats/bot-launch-sync'
import { normalizeBotProjectUpdate } from '../../../../shared/bots/workspaces/bot-project-context'
import { sameBotAgentSetup } from '../../../../shared/bots/settings/bot-agent-setup'
import { botProjectIds, normalizeBotProjectIds, type Bot } from '#shared/bot-types'
import { BOT_TELEGRAM_OFF } from '../../../../shared/connector-bot-telegram-contract'
import { telegramConnectorOn } from '../../../telegram/telegram-switch'

type BotUpdateField = keyof BotUpdateParams['updates']

const PROJECT_FIELDS = new Set<BotUpdateField>([
  'projectId',
  'projectIds',
  'projectSecretGrants',
  'skillProjects'
])

function sameIds(left: readonly string[], right: readonly string[]): boolean {
  return left.length === right.length && left.every((id, index) => id === right[index])
}

/** An edit made under another project than the bot has now. An older Orca of the owner's doesn't say which
 *  it was made under; that counts only once a teammate chose the project, which its window may not show yet. */
function refuseMisplacedEdit(
  { forProjectId, updates }: BotUpdateParams,
  current: Bot,
  isTeammate: boolean
): void {
  if (!isBotLevelsReleased()) {
    return
  }
  if (forProjectId !== undefined && forProjectId !== (current.projectId ?? null)) {
    throw new InvalidArgumentError('This bot’s project just changed. Try again.')
  }
  const project =
    updates.projectId !== undefined
      ? updates.projectId
      : updates.projectIds !== undefined
        ? (normalizeBotProjectIds(updates.projectIds ?? [])[0] ?? null)
        : forProjectId
  if (
    updates.projectSecretGrants?.length &&
    !project &&
    (isTeammate || current.projectByTeammate)
  ) {
    throw new InvalidArgumentError(
      'A teammate changed this bot’s project. Update Orca on this computer to change its secrets.'
    )
  }
}

export async function updateBot(params: BotUpdateParams, context: RpcContext) {
  const u = params.updates
  const share = botShareScopeOf(context)
  const isTeammate = share !== null
  if (u.slackMirror !== undefined) {
    const refusal = 'Only the owner can change what posts to Slack'
    ownerOnly(context, refusal)
    if (isTeammate) {
      throw new InvalidArgumentError(refusal)
    }
  }
  if (u.codeWork !== undefined || u.questions !== undefined) {
    await ownersRequestOnly(context, BOT_WORK_CHOICES_REFUSAL, {
      botToken: params.botToken,
      shared:
        context.runtime.parts.bots.records.list().find(({ id }) => id === params.botId) ?? null
    })
  }
  if (u.telegramBots !== undefined && !telegramConnectorOn()) {
    throw new Error(BOT_TELEGRAM_OFF)
  }
  // Projects have their own gate below, which also lets the owner's terminal through.
  if (NOT_FOR_AGENTS.some((field) => !PROJECT_FIELDS.has(field) && u[field] !== undefined)) {
    ownerOnly(context, NOT_FOR_AGENTS_REFUSAL)
  }
  if (share) {
    refuseTeammateBotUpdate(share, u)
  }
  if (u.projectId !== undefined || u.projectIds !== undefined) {
    const refusal =
      'Only your owner changes which Projects your bot is bound to, from Orca or their terminal.'
    // Never pass `shared`: only the owner, not a joined teammate asking in the bot's chat, may rebind it.
    await ownersRequestOnly(context, refusal, { botToken: params.botToken })
  }
  const hasSetupMutation =
    u.setupEdit !== undefined || u.agent !== undefined || u.launch !== undefined
  const sw = createBotUpdateSwitchTracker(
    u.setupEdit ? 'bot_set' : 'settings',
    isAgentRpcCaller(context.caller),
    context
  )
  const preparedSetup = hasSetupMutation
    ? await prepareBotAgentSetupUpdate(
        context.runtime,
        params.botId,
        u,
        context.caller,
        sw.onStage
      ).catch(sw.onFail)
    : null
  const { setupEdit: _setupEdit, ...rawPersistedUpdates } = params.updates
  const { sidebarOrder: _ignoredSidebarOrder, ...teammateSafeUpdates } = rawPersistedUpdates
  // Mixed versions: older teammate clients send sidebarOrder on drag; ignore it without failing the update.
  const persistedUpdates = isTeammate ? teammateSafeUpdates : rawPersistedUpdates
  const hasNonSetupFields = Object.keys(persistedUpdates).some(
    (key) => key !== 'agent' && key !== 'launch'
  )
  let projectChanged = false
  const prior: { setup: Pick<Bot, 'agent' | 'launch'> | null } = { setup: null }
  const updatePromise = context.runtime.parts.bots.records.update(params.botId, (current) => {
    refuseMisplacedEdit(params, current, isTeammate)
    if (
      isTeammate &&
      [...PROJECT_FIELDS].some((field) => u[field] !== undefined) &&
      !choosesOfferedProjects(u, current, teammateProjectChoices(context.runtime, current))
    ) {
      throw new InvalidArgumentError('This project can’t be chosen from your computer.')
    }
    prior.setup = { agent: current.agent, ...(current.launch ? { launch: current.launch } : {}) }
    const setupFields = preparedSetup ? preparedSetup.resolve(current) : undefined
    if (
      (preparedSetup && setupFields === null && !hasNonSetupFields) ||
      (!preparedSetup && Object.keys(persistedUpdates).length === 0)
    ) {
      return null
    }
    const nextUpdates = withoutOlderAppPeople({
      ...persistedUpdates,
      ...setupFields
    })
    const normalized = normalizeBotProjectUpdate(current, nextUpdates)
    const nextProjectIds =
      normalized.projectIds !== undefined
        ? normalizeBotProjectIds(normalized.projectIds ?? [])
        : normalized.projectId !== undefined
          ? normalizeBotProjectIds(normalized.projectId ? [normalized.projectId] : [])
          : null
    projectChanged = nextProjectIds !== null && !sameIds(botProjectIds(current), nextProjectIds)
    // With the project itself: an edit coming right after it already sees whose choice it was.
    return projectChanged
      ? { ...normalized, projectByTeammate: isTeammate ? true : undefined }
      : normalized
  })
  const bot = await updatePromise.catch(sw.onFail)
  if (u.paused === true) {
    // At once, so it comes ahead of work begun after a Resume. Not awaited: a bot pausing itself
    // hears its answer, and a slow Stop shows in its own chat.
    void stopPausedBot(context.runtime, bot)
  }
  const agentChanged = prior.setup !== null && prior.setup.agent !== bot.agent
  const launchChanged =
    prior.setup !== null &&
    (agentChanged ||
      !sameBotAgentSetup(prior.setup, {
        agent: bot.agent,
        ...(bot.launch ? { launch: bot.launch } : {})
      }))
  if (launchChanged && prior.setup) {
    const changedBy = botUpdateChangeOriginOf(context, params)
    const status = await syncBotLaunchOptions(context.runtime, bot.id, bot, prior.setup, changedBy)
    if (agentChanged) {
      sw.onSynced(status)
    }
  }
  if (params.updates.permissionMode !== undefined) {
    await syncBotHomePermission(context.runtime, bot.id)
  }
  if (
    params.updates.skillProjects !== undefined ||
    params.updates.projectId !== undefined ||
    params.updates.projectIds !== undefined
  ) {
    // Replies after the links and caches change, so a `/` menu opened next lists them.
    const repos = context.runtime.parts.catalog.listRepos()
    const projectStore = {
      getRepo: (repoId: string) => repos.find((entry) => entry.id === repoId),
      getProjects: () => context.runtime.listProjects(),
      getProjectHostSetups: () => context.runtime.listVisibleProjectHostSetups()
    }
    const effectiveSkillProjects = mergeBotEffectiveSkillRepoIds(bot, projectStore)
    const disabledSkills = getBotProjectDisabledSkills(bot, projectStore)
    await relinkBotSkills({ ...bot, skillProjects: effectiveSkillProjects }, repos, disabledSkills)
  }
  if (projectChanged) {
    // Drop live host MCP reach immediately and relaunch running chats on next turn with the new project.
    const home = botHomeFolder(bot)
    advanceBotToolsEpoch(home)
    await botToolRelay.revokeHostMcp(bot.id, home)
    context.runtime.parts.events.notifyMcpServersChanged()
  }
  if (
    params.updates.agent !== undefined ||
    (prior.setup !== null && prior.setup.agent !== bot.agent)
  ) {
    void linkBotOwnSkills(botHomeFolder(bot), { agent: bot.agent }).catch(() => {})
  }
  if (params.updates.paused === true) {
    await dropUnreadBotRequests(context.runtime, bot.id, 'paused')
  } else if (params.updates.paused === false && !bot.paused) {
    // Every resume, not only a seen transition: a pause still being saved reads as unpaused here.
    releaseHeldBotMail(context.runtime, bot)
  }
  const { removeMember, removeMembers = [], addMembers = [] } = params.updates
  // Who can ask decides who may make this host run commands, so the device that changed it is kept on record.
  const removed = [...(removeMember ? [removeMember] : []), ...removeMembers]
  const changes = [
    ...removed.map((key) => ({ change: 'removed', key })),
    ...addMembers.map((member) => ({ change: 'added', key: member }))
  ]
  for (const { change, key } of changes) {
    console.info(`[bots] person ${change} ${change === 'added' ? 'to' : 'from'} Who can ask`, {
      botId: params.botId,
      source: key.source ?? 'slack',
      memberId: key.id,
      deviceId: context.pairedDeviceId ?? null
    })
  }
  return changedBotAnswer(context, bot)
}
