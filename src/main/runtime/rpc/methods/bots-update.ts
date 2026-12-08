// `bots.update`: the owner-only fields refused to anyone else, then the update and what follows it.
import type { BotUpdateParams } from '../../../../shared/rpc-contract/bots-params'
import { ownerOnly } from './bots-caller-gates'
import { botShareScopedView } from '../../../bots/team-share/bot-share-scoped-view'
import { dropUnreadBotRequests } from './orchestration/messaging/bot-request-outcome'
import { releaseHeldBotMail } from '../../../bots/bot-paused-mail'
import type { RpcContext } from '../core'
import { relinkBotSkills } from '../../../bots/bot-skill-projects'
import {
  getBotProjectDisabledSkills,
  mergeBotEffectiveSkillRepoIds
} from '../../../bots/bot-project-runtime-env'
import { linkBotOwnSkills } from '../../../bots/bot-own-skills'
import { botHomeFolder } from '../../../bots/bot-home'
import { advanceBotToolsEpoch } from '../../../bots/bot-tools-revision'
import { botToolRelay } from '../../../bots/tool-relay/bot-tool-relay'
import { normalizeBotProjectUpdate } from '../../../../shared/bots/bot-project-context'
import type { Bot } from '../../../../shared/bot-types'
import { botLaunchSeedOptions, sameBotLaunchSeed } from '../../../../shared/bots/bot-launch'
import { folderWorkspaceKey } from '../../../../shared/workspace/identity/workspace-scope'
import { supportedStructuredSeedOptions } from '../../agent-session/installation/structured-agent-runtime-metadata'

async function pushBotLaunchOptionsToSessions(
  runtime: RpcContext['runtime'],
  bot: Pick<Bot, 'id' | 'agent' | 'folderWorkspaceId'>,
  seed: Readonly<Record<string, string>>
): Promise<void> {
  const { sessionIds } = await runtime.listWorkspaceStructuredSessions(
    folderWorkspaceKey(bot.folderWorkspaceId)
  )
  if (sessionIds.length === 0) {
    return
  }
  const store = await runtime.openAgentSessionRecordStore()
  const now = Date.now()
  for (const sessionId of sessionIds) {
    const record = store.getRecord(sessionId)
    if (!record || record.provider !== bot.agent) {
      continue
    }
    // A saved seed can name a key this provider does not register (for example a Codex-only
    // serviceTier on a Claude bot); writing it would refuse every later send from that chat.
    const supported = supportedStructuredSeedOptions(record.provider, seed)
    if (Object.keys(supported).length === 0) {
      continue
    }
    try {
      await store.replaceSessionOptions({
        sessionId,
        fence: record.lease.runtimeFence,
        options: supported,
        now
      })
    } catch (error: unknown) {
      console.warn('[bots] could not update session options after bot launch change', {
        botId: bot.id,
        sessionId,
        error
      })
    }
  }
}

export async function updateBot(params: BotUpdateParams, context: RpcContext) {
  if (params.updates.slackMirror !== undefined) {
    ownerOnly(context, 'Only the owner can change what posts to Slack')
  }
  const u = params.updates
  if (
    u.members !== undefined ||
    u.addMembers !== undefined ||
    u.permissionMode !== undefined ||
    u.projectId !== undefined ||
    u.projectSecretGrants !== undefined
  ) {
    ownerOnly(context, 'Only your owner changes your Who can ask or permissions, in Orca.')
  }
  let projectChanged = false
  let previousLaunch: Bot['launch']
  const bot = await context.runtime.bots.update(params.botId, (current) => {
    previousLaunch = current.launch
    const normalized = normalizeBotProjectUpdate(current.projectId, params.updates)
    projectChanged =
      params.updates.projectId !== undefined && current.projectId !== normalized.projectId
    return normalized
  })
  const nextLaunchSeed = botLaunchSeedOptions(bot.launch)
  if (
    params.updates.launch !== undefined &&
    nextLaunchSeed !== undefined &&
    !sameBotLaunchSeed(botLaunchSeedOptions(previousLaunch), nextLaunchSeed)
  ) {
    // The new launch is already saved. A propagation failure (listing the bot home, opening the
    // record store) must not reject the RPC and skip the post-save effects below: an identical
    // retry computes those as unchanged. Per-session write failures are logged in the helper.
    try {
      await pushBotLaunchOptionsToSessions(context.runtime, bot, nextLaunchSeed)
    } catch (error: unknown) {
      console.warn('[bots] could not propagate the bot launch change to its sessions', {
        botId: bot.id,
        error
      })
    }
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
