// `bots.update`: the owner-only fields refused to anyone else, then the update and what follows it.
import type { BotUpdateParams } from '../../../../shared/rpc-contract/bots-params'
import { ownerOnly } from './bots-caller-gates'
import {
  BOT_ACCOUNT_PROVIDERS,
  BOT_ACCOUNT_PROVIDER_LABELS
} from '../../../../shared/bots/bot-accounts'
import { botAccountAvailable } from '../../../bots/bot-session-account'
import { botShareScopedView } from '../../../bots/team-share/bot-share-scoped-view'
import { dropUnreadBotRequests } from './orchestration/messaging/bot-request-outcome'
import { releaseHeldBotMail } from '../../../bots/bot-paused-mail'
import { InvalidArgumentError, type RpcContext } from '../core'
import { botShareScopeOf } from '../../../bots/team-share/bot-share-chats'
import { syncBotHomePermission } from '../../../bots/bot-home-permission-sync'
import { relinkBotSkills } from '../../../bots/bot-skill-projects'
import { retireAtRestCommandContext } from '../../../native-chat/agent-session-wire/options/at-rest-command-context'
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
  if (u.accounts !== undefined) {
    // Which subscription the host bills is the host's choice, like `orca account select`.
    if (botShareScopeOf(context)) {
      throw new InvalidArgumentError("Only this agent's owner picks the account it runs on.")
    }
    const settings = context.runtime.savedBotAccounts()
    for (const provider of BOT_ACCOUNT_PROVIDERS) {
      const accountId = u.accounts[provider]
      if (accountId && !botAccountAvailable(settings, provider, accountId)) {
        throw new InvalidArgumentError(
          `No saved ${BOT_ACCOUNT_PROVIDER_LABELS[provider]} account on this computer has id "${accountId}". Run orca account list --agent ${provider}.`
        )
      }
    }
  }
  let projectChanged = false
  const prior: { setup: Pick<Bot, 'agent' | 'launch'> | null; claude?: string } = { setup: null }
  const bot = await context.runtime.bots.update(params.botId, (current) => {
    prior.claude = current.accounts?.claude
    prior.setup = { agent: current.agent, ...(current.launch ? { launch: current.launch } : {}) }
    const normalized = normalizeBotProjectUpdate(current.projectId, params.updates)
    projectChanged =
      params.updates.projectId !== undefined && current.projectId !== normalized.projectId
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
  if (prior.claude !== bot.accounts?.claude) {
    // Its chats' resting `/` menus list another account's commands now, in every folder it works in.
    retireAtRestCommandContext()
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
