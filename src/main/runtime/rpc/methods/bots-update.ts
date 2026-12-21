// `bots.update`: the owner-only fields refused to anyone else, then the update and what follows it.
import type { BotHostUpdates, BotUpdateParams } from '../../../../shared/rpc-contract/bots-params'
import { matchesAgentsMdBinding } from '../../../../shared/bots/bot-project-agents-md'
import { localDiscoveryRoot } from '../../../bots/bot-project-agents-md'
import { currentAgentsMdBinding } from '../../../bots/bot-project-session-context'
import { ownerOnly } from './bots-caller-gates'
import { prepareBotAgentSetupUpdate } from '../../../bots/bot-agent-setup-validation'
import { botShareScopedView } from '../../../bots/team-share/bot-share-scoped-view'
import { dropUnreadBotRequests } from './orchestration/messaging/bot-request-outcome'
import { releaseHeldBotMail } from '../../../bots/bot-paused-mail'
import { InvalidArgumentError, type RpcContext } from '../core'
import { botShareScopeOf } from '../../../bots/team-share/bot-share-chats'
import { syncBotHomePermission } from '../../../bots/bot-home-permission-sync'
import { relinkBotSkills } from '../../../bots/bot-skill-projects'
import {
  getBotProjectDisabledSkills,
  mergeBotEffectiveSkillRepoIds
} from '../../../bots/bot-project-runtime-env'
import { linkBotOwnSkills } from '../../../bots/bot-own-skills'
import { botHomeFolder } from '../../../bots/bot-home'
import { advanceBotToolsEpoch } from '../../../bots/bot-tools-revision'
import { botToolRelay } from '../../../bots/tool-relay/bot-tool-relay'
import { botUpdateChangeOriginOf } from '../callers/rpc-change-origin'
import { syncBotLaunchOptions } from '../../../bots/bot-launch-sync'
import { normalizeBotProjectUpdate } from '../../../../shared/bots/bot-project-context'
import { sameBotAgentSetup } from '../../../../shared/bots/bot-agent-setup'
import type { Bot } from '../../../../shared/bot-types'
import { BOT_TELEGRAM_OFF } from '../../../../shared/connector-bot-telegram-contract'
import { telegramConnectorOn } from '../../../telegram/telegram-switch'

export async function updateBot(params: BotUpdateParams, context: RpcContext) {
  const u = params.updates
  const isTeammate = Boolean(botShareScopeOf(context))
  if (u.slackMirror !== undefined) {
    const refusal = 'Only the owner can change what posts to Slack'
    ownerOnly(context, refusal)
    if (isTeammate) {
      throw new InvalidArgumentError(refusal)
    }
  }
  if (u.telegramBots !== undefined && !telegramConnectorOn()) {
    throw new Error(BOT_TELEGRAM_OFF)
  }
  if (
    u.members !== undefined ||
    u.addMembers !== undefined ||
    u.removeMember !== undefined ||
    u.removeMembers !== undefined ||
    u.permissionMode !== undefined ||
    u.projectId !== undefined ||
    u.loadProjectAgentsMd !== undefined ||
    u.projectSecretGrants !== undefined
  ) {
    const refusal = 'Only your owner changes your Who can ask or permissions, in Orca.'
    ownerOnly(context, refusal)
    // A teammate's Orca may rename the shared agent, not change who reaches it or its permission.
    if (isTeammate) {
      throw new InvalidArgumentError(refusal)
    }
  }
  if (
    isTeammate &&
    (u.slack !== undefined ||
      u.slackApps !== undefined ||
      u.linear !== undefined ||
      u.linearWorkspaces !== undefined ||
      u.github !== undefined ||
      u.discordServers !== undefined ||
      u.telegramBots !== undefined ||
      u.larkApps !== undefined)
  ) {
    throw new InvalidArgumentError(
      'Only the owner can change connector bindings through bots.update.'
    )
  }
  const grant = u.loadProjectAgentsMd
  // Capture the immutable stored record before any await. Even a second switch-off while
  // already off writes a new record and must supersede an outstanding probe.
  const currentBot = () => context.runtime.bots.list().find((bot) => bot.id === params.botId)
  const expected = grant ? currentBot() : undefined
  const hasSetupMutation =
    u.setupEdit !== undefined || u.agent !== undefined || u.launch !== undefined
  const preparedSetup = hasSetupMutation
    ? await prepareBotAgentSetupUpdate(context.runtime, params.botId, u, context.caller)
    : null
  const { setupEdit: _setupEdit, ...persistedUpdates } = params.updates
  const hasNonSetupFields = Object.keys(persistedUpdates).some(
    (key) => key !== 'agent' && key !== 'launch'
  )
  let projectChanged = false
  const prior: { setup: Pick<Bot, 'agent' | 'launch'> | null } = { setup: null }
  const validateGrant = () => {
    if (
      !expected ||
      currentBot() !== expected ||
      (u.projectId !== undefined && u.projectId !== expected.projectId) ||
      !matchesAgentsMdBinding(
        grant,
        currentAgentsMdBinding(expected, context.runtime.requireStore())
      )
    ) {
      throw new InvalidArgumentError(
        'The bound repository changed or is unavailable. Refresh the project before enabling AGENTS.md.'
      )
    }
  }
  if (grant) {
    // Never probe an unverified caller path or hold the shared mutation queue during checkout I/O.
    validateGrant()
    if (!(await localDiscoveryRoot(grant.path))) {
      throw new InvalidArgumentError('Orca cannot safely open this local checkout for AGENTS.md.')
    }
  }
  const edit = (current: Bot) => {
    if (grant) {
      validateGrant()
    }
    prior.setup = { agent: current.agent, ...(current.launch ? { launch: current.launch } : {}) }
    const setupFields = preparedSetup ? preparedSetup.resolve(current) : undefined
    if (preparedSetup && setupFields === null && !hasNonSetupFields) {
      return null
    }
    const nextUpdates: BotHostUpdates = {
      ...persistedUpdates,
      ...setupFields
    }
    const normalized = normalizeBotProjectUpdate(current.projectId, nextUpdates)
    projectChanged =
      nextUpdates.projectId !== undefined && current.projectId !== normalized.projectId
    return normalized
  }
  const bot = await context.runtime.bots.update(
    params.botId,
    edit,
    grant ? validateGrant : undefined
  )
  const launchChanged =
    prior.setup !== null &&
    (prior.setup.agent !== bot.agent ||
      !sameBotAgentSetup(prior.setup, {
        agent: bot.agent,
        ...(bot.launch ? { launch: bot.launch } : {})
      }))
  if (launchChanged && prior.setup) {
    const changedBy = botUpdateChangeOriginOf(context, params)
    await syncBotLaunchOptions(context.runtime, bot.id, bot, prior.setup, changedBy)
  }
  if (params.updates.permissionMode !== undefined) {
    await syncBotHomePermission(context.runtime, bot.id)
  }
  if (params.updates.skillProjects !== undefined || params.updates.projectId !== undefined) {
    // Replies after the links and caches change, so a `/` menu opened next lists them.
    const repos = context.runtime.listRepos()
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
    context.runtime.notifyMcpServersChanged()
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
  // A teammate's copy, as their list has it: never the share list, and their own Home.
  return { bot: botShareScopedView(context)?.['bots.list']([bot])[0] ?? bot }
}
