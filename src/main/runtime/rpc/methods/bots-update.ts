// `bots.update`: the owner-only fields refused to anyone else, then the update and what follows it.
import type { BotHostUpdates, BotUpdateParams } from '../../../../shared/rpc-contract/bots-params'
import { matchesAgentsMdBinding } from '#shared/bots/bot-project-agents-md'
import { projectCheckoutIdentity } from '../../../bots/workspaces/bot-project-agents-md'
import { currentAgentsMdBinding } from '../../../bots/workspaces/bot-project-session-context'
import {
  commitAgentSessionPublicationFence,
  holdAgentSessionPublicationFence
} from '../../agent-session/agent-session-publication-fence'
import { isBotOwnerDesktop, ownerOnly } from './bots/access/caller-gates'
import { prepareBotAgentSetupUpdate } from '../../../bots/settings/bot-agent-setup-validation'
import { createBotUpdateSwitchTracker } from '../../../telemetry/bot-outcomes'
import { isAgentRpcCaller } from '../callers/rpc-caller-identity'
import { botShareScopedView } from '../../../bots/team-share/bot-share-scoped-view'
import { dropUnreadBotRequests } from './orchestration/messaging/bot-request-outcome'
import { releaseHeldBotMail } from '../../../bots/chats/bot-paused-mail'
import { InvalidArgumentError, type RpcContext } from '../core'
import { botShareScopeOf } from '../../../bots/team-share/bot-share-chats'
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
  if (u.loadProjectAgentsMd) {
    if (!isBotOwnerDesktop(context)) {
      throw new InvalidArgumentError('Enable AGENTS.md on the computer hosting this bot.')
    }
    // Settings sends a standalone grant. Reject combined edits before preparing or writing the Home.
    if (Object.keys(u).some((key) => key !== 'loadProjectAgentsMd')) {
      throw new InvalidArgumentError('Enable AGENTS.md separately from other bot changes.')
    }
    return { bot: await enableProjectAgentsMd(context, params.botId, u.loadProjectAgentsMd) }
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
  const updatePromise = context.runtime.bots.update(params.botId, (current) => {
    prior.setup = { agent: current.agent, ...(current.launch ? { launch: current.launch } : {}) }
    const setupFields = preparedSetup ? preparedSetup.resolve(current) : undefined
    if (
      (preparedSetup && setupFields === null && !hasNonSetupFields) ||
      (!preparedSetup && Object.keys(persistedUpdates).length === 0)
    ) {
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
  })
  const bot = await updatePromise.catch(sw.onFail)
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
  // A teammate's copy, as their list has it: never the share list, and their own Home.
  return { bot: botShareScopedView(context)?.['bots.list']([bot])[0] ?? bot }
}

async function enableProjectAgentsMd(
  { runtime }: RpcContext,
  botId: string,
  grant: Exclude<Bot['loadProjectAgentsMd'], false | undefined>
): Promise<Bot> {
  const store = runtime.requireStore()
  const changed = () =>
    new InvalidArgumentError(
      'The bound repository changed or is unavailable. Refresh the project before enabling AGENTS.md.'
    )
  const validate = () => {
    const bot = runtime.bots.list().find((entry) => entry.id === botId)
    if (
      !bot ||
      runtime.requireStore() !== store ||
      !matchesAgentsMdBinding(grant, currentAgentsMdBinding(bot, store))
    ) {
      throw changed()
    }
  }
  validate()
  // Saving another bot can rebuild shared records. Only a write to this bot (including
  // another switch-off while already off) or a failed eligibility check cancels the grant.
  const held = holdAgentSessionPublicationFence([JSON.stringify(['bot', botId])])
  try {
    const checkoutId = await projectCheckoutIdentity(grant.path)
    if (!checkoutId) {
      throw new InvalidArgumentError('Orca cannot safely open this local checkout for AGENTS.md.')
    }
    const approved = { ...grant, checkoutId }
    return await runtime.bots.update(botId, { loadProjectAgentsMd: approved }, () => {
      validate()
      try {
        commitAgentSessionPublicationFence(held.fence)
      } catch {
        throw changed()
      }
    })
  } finally {
    held.release()
  }
}
