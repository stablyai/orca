// `bots.update`: the owner-only fields refused to anyone else, then the update and what follows it.
import type { BotUpdateParams } from '../../../../shared/rpc-contract/bots-params'
import {
  listBotGatewayAgents,
  requireGatewayOwner,
  requireGatewayTarget
} from './bots-gateway-binding'
import { ownerOnly } from './bots-caller-gates'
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
  if (u.telegramMirror !== undefined) {
    const refusal = 'Only the owner can change what posts to Telegram'
    ownerOnly(context, refusal)
    if (isTeammate) {
      throw new InvalidArgumentError(refusal)
    }
  }
  if ((u.telegramBots !== undefined || u.telegramMirror !== undefined) && !telegramConnectorOn()) {
    throw new Error(BOT_TELEGRAM_OFF)
  }
  if (
    u.members !== undefined ||
    u.addMembers !== undefined ||
    u.removeMember !== undefined ||
    u.removeMembers !== undefined ||
    u.permissionMode !== undefined ||
    u.projectId !== undefined ||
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
  // Discovery is asynchronous; compare against the actual saved binding inside the queue.
  const agents =
    u.agent === 'openclaw' || u.gatewayAgent !== undefined
      ? await listBotGatewayAgents(context)
      : []
  let projectChanged = false
  const prior: { setup: Pick<Bot, 'agent' | 'launch'> | null } = { setup: null }
  const bot = await context.runtime.bots.update(params.botId, (current) => {
    const nextAgent = u.agent ?? current.agent
    const switching =
      current.agent !== nextAgent && (current.agent === 'openclaw' || nextAgent === 'openclaw')
    if (switching || u.gatewayAgent !== undefined) {
      requireGatewayOwner(context)
    }
    if (
      u.gatewayAgent !== undefined &&
      (nextAgent !== 'openclaw' ||
        (current.gatewayAgent && current.gatewayAgent !== u.gatewayAgent))
    ) {
      throw new InvalidArgumentError('Create a separate bot to use a different OpenClaw agent.')
    }
    if (nextAgent === 'openclaw' && (switching || u.gatewayAgent !== undefined)) {
      requireGatewayTarget(u.gatewayAgent ?? current.gatewayAgent, agents)
    }
    prior.setup = { agent: current.agent, ...(current.launch ? { launch: current.launch } : {}) }
    const normalized = normalizeBotProjectUpdate(current.projectId, { ...u })
    projectChanged =
      params.updates.projectId !== undefined && current.projectId !== normalized.projectId
    // An explicitly undefined optional field must not erase a retained identity.
    if (normalized.gatewayAgent === undefined) {
      delete normalized.gatewayAgent
    }
    return normalized
  })
  const launchChanged =
    params.updates.launch !== undefined &&
    prior.setup !== null &&
    (prior.setup.agent === bot.agent
      ? !sameBotAgentSetup(prior.setup, {
          agent: bot.agent,
          ...(bot.launch ? { launch: bot.launch } : {})
        })
      : bot.launch !== undefined)
  if (launchChanged && prior.setup) {
    await syncBotLaunchOptions(context.runtime, bot.id, bot.agent, prior.setup)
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
  if (params.updates.agent !== undefined) {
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
