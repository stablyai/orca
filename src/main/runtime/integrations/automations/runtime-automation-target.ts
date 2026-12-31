import { isDeepStrictEqual } from 'node:util'
import type {
  Automation,
  AutomationBotTarget,
  AutomationWorkspaceMode
} from '../../../../shared/automations/automation-definition'
import type { Bot } from '../../../../shared/bot-types'
import { BOT_AGENTS, isBuiltInBotAgent } from '#shared/bots/core/bot-agents'
import { quotePosixDoubleQuotedUnlessPlain } from '../../../../shared/shell/launch/shell-argument-quoting'
import { assertHostBotsEnabled } from '../../../bots/access/bot-team-policy'
import type { Repo } from '../../../../shared/repository/repo-types'
import { folderWorkspaceKey } from '../../../../shared/workspace/identity/workspace-scope'
import { hasExtraAgentArgs } from '../../../../shared/agent-launch/startup/automation-extra-agent-args'
import {
  hostAnswersThreads,
  THREAD_REPLIES_UNSUPPORTED,
  type AutomationEventTrigger
} from '../../../../shared/automation-event-triggers'
import { botEventTriggerRefusal } from '../../../../shared/bot-event-sources'
import {
  botAutomationSetup,
  chatRunAgentSetupRefusal
} from '../../../../shared/bots/settings/bot-agent-setup'
import type { RuntimeStore } from '../../construction/runtime-store-contract'
import { hostQualifiedRepoSelector } from '../../workspaces/catalog/runtime-repo-selector'
import { parseExecutionHostId } from '../../../../shared/execution-host/execution-host'
import {
  assertAutomationRunContextMatchesTarget,
  type RuntimeAutomationCreateInput,
  type RuntimeAutomationTargetInput,
  type RuntimeAutomationTargetResolvers
} from './runtime-automation-run-context'
import type { RuntimeAutomationController } from './runtime-automation-controller'

export type { RuntimeAutomationTargetResolvers }

export type RuntimeAutomationTarget = {
  projectId: string
  workspaceMode: AutomationWorkspaceMode
  workspaceId?: string | null
  workspace?: Awaited<ReturnType<RuntimeAutomationTargetResolvers['showManagedWorktree']>> | null
  repo: Repo | null
}

export async function resolveRuntimeAutomationTarget(
  resolvers: RuntimeAutomationTargetResolvers,
  input: RuntimeAutomationTargetInput,
  current?: Automation
): Promise<RuntimeAutomationTarget> {
  const hasRepo = input.repo !== undefined
  const hasWorkspace = input.workspace !== undefined
  if (
    current?.workspaceMode === 'existing' &&
    hasRepo &&
    !hasWorkspace &&
    input.workspaceMode !== 'new_per_run'
  ) {
    throw new Error(
      'Repo updates for existing-workspace automation require workspaceMode new_per_run.'
    )
  }
  const contextHost = parseExecutionHostId(
    input.runContext?.hostId ??
      (!input.repo && !input.workspace ? current?.runContext?.hostId : undefined)
  )
  const hostId = contextHost?.kind === 'runtime' ? 'local' : contextHost?.id
  const workspace = input.workspace
    ? await resolvers.showManagedWorktree(input.workspace, hostId)
    : null
  const repoSelector =
    input.repo ??
    (workspace?.repoId
      ? `id:${workspace.repoId}`
      : current?.projectId
        ? `id:${current.projectId}`
        : null)
  const repo = repoSelector
    ? await resolvers.showRepo(hostQualifiedRepoSelector(repoSelector, hostId ?? workspace?.hostId))
    : null
  const workspaceMode =
    input.workspaceMode ??
    (workspace
      ? 'existing'
      : input.repo && !current
        ? 'new_per_run'
        : (current?.workspaceMode ?? 'new_per_run'))
  if (workspaceMode === 'existing') {
    const workspaceId = workspace?.id ?? current?.workspaceId
    const projectId = workspace?.repoId ?? current?.projectId
    if (repo && repo.id !== projectId) {
      throw new Error('Selected workspace belongs to a different repo.')
    }
    if (!workspaceId || !projectId) {
      throw new Error('Existing-workspace automation requires --workspace.')
    }
    return { projectId, workspaceMode, workspaceId, repo, workspace }
  }
  const projectId = repo?.id ?? workspace?.repoId ?? current?.projectId
  if (!projectId) {
    throw new Error('Automation requires --repo or --workspace.')
  }
  return { projectId, workspaceMode: 'new_per_run', workspaceId: null, repo }
}

export async function resolveAutomationCreateTarget(
  controller: Pick<RuntimeAutomationController, 'takesThreadReplies' | 'webhooks'>,
  store: RuntimeStore,
  resolvers: RuntimeAutomationTargetResolvers,
  input: RuntimeAutomationCreateInput,
  pendingOfferBotId?: string
) {
  const bot = requireCreatableAutomationBot(store, input, controller.webhooks, pendingOfferBotId)
  assertThreadReplies(controller.takesThreadReplies, input.bot, input.on)
  const target = bot
    ? botAutomationTarget(bot)
    : await resolveRuntimeAutomationTarget(resolvers, input)
  assertAutomationRunContextMatchesTarget(input.runContext, target.repo)
  if (input.reuseSession && target.workspaceMode !== 'existing') {
    throw new Error('Session reuse requires an existing workspace target.')
  }
  return { bot, target }
}

export function requireAutomationBot(
  store: RuntimeStore | null,
  target: AutomationBotTarget,
  pendingOfferBotId?: string
): Bot {
  // Every client creates or retargets an automation to a bot through here.
  assertHostBotsEnabled(store?.getSettings())
  const bots =
    pendingOfferBotId === target.botId ? store?.getBotsIncludingPending() : store?.getBots()
  const bot = bots?.find((entry) => entry.id === target.botId)
  if (!bot) {
    throw new Error('bot_not_found')
  }
  return bot
}

/** Again at the write: a bot deleted while a save awaited its lookups must not get the automation. */
export function assertAutomationBotAtWrite(
  store: RuntimeStore | null,
  target: AutomationBotTarget | null | undefined,
  pendingOfferBotId?: string
): void {
  if (target) {
    requireAutomationBot(store, target, pendingOfferBotId)
  }
}

/** A bot has no project: runs go to its folder, and re-resolve it and the agent from the bot. */
export function botAutomationTarget(bot: Bot): RuntimeAutomationTarget {
  return {
    projectId: '',
    workspaceMode: 'existing',
    workspaceId: folderWorkspaceKey(bot.folderWorkspaceId),
    repo: null
  }
}

type BotOwnedSettings = {
  agentId?: string
  extraAgentArgs?: string
  reuseSession?: boolean
  runContext?: unknown
  sourceContext?: unknown
  repo?: string
  workspace?: string
  workspaceMode?: string
}

/** The agent a bot automation's runs start on, as its record keeps it; refused when the target
 *  continues a chat, which stays on that chat's agent. */
export function botAutomationAgent(
  target: AutomationBotTarget | undefined,
  bot: Pick<Bot, 'agent' | 'launch'>
): Bot['agent'] {
  if (target?.agentSetup && target.runsIn !== 'new') {
    throw new Error(chatRunAgentSetupRefusal())
  }
  return target ? botAutomationSetup(target, bot).agent : bot.agent
}

/** The schema takes any well-formed id as a custom agent's, so one that names no agent on this host would
 *  be saved and every run fail. An edit that keeps the saved agent still saves once that agent is removed. */
export function assertBotAutomationAgentExists(
  store: RuntimeStore | null,
  target: AutomationBotTarget,
  saved?: AutomationBotTarget
): void {
  const agent = target.agentSetup?.agent
  if (!agent || agent === saved?.agentSetup?.agent || isBuiltInBotAgent(agent)) {
    return
  }
  const custom = (store?.getSettings().customAcpAgents ?? []).map((entry) => entry.id)
  if (!custom.includes(agent)) {
    throw new Error(
      `Bots can't run on ${agent}; use one of: ${[...BOT_AGENTS, ...custom].join(', ')}.`
    )
  }
}

/** The bot supplies the agent, session and place to run, so these would be saved but never used. */
export function assertNoBotOwnedSettings(input: BotOwnedSettings, botAgent: string): void {
  if (
    (input.agentId !== undefined && input.agentId !== botAgent) ||
    hasExtraAgentArgs(input.extraAgentArgs) ||
    input.reuseSession ||
    input.runContext ||
    input.sourceContext ||
    input.repo !== undefined ||
    input.workspace !== undefined ||
    (input.workspaceMode !== undefined && input.workspaceMode !== 'existing')
  ) {
    throw new Error("A bot automation runs with the bot's own agent, session and folder.")
  }
}

/** A rule from a source the bot has no connector for would be saved and never fire. */
export function assertBotHearsEventTriggers(
  bot: Bot,
  on: readonly AutomationEventTrigger[] | undefined
): void {
  const refusal = botEventTriggerRefusal(bot, on ?? [])
  if (refusal) {
    throw new Error(refusal)
  }
}

/** A rule an older cloud reads without its thread would lose every final post, so it is never saved. */
export function assertThreadReplies(
  takesThreadReplies: () => boolean,
  next: AutomationBotTarget | undefined,
  on: readonly AutomationEventTrigger[] | undefined,
  current?: Pick<Automation, 'bot'>
): void {
  if (
    next?.resultsTo === 'thread' &&
    !(next.runsIn === 'chat' && next.chat) &&
    current?.bot?.resultsTo !== 'thread' &&
    !hostAnswersThreads(on) &&
    !takesThreadReplies()
  ) {
    throw new Error(THREAD_REPLIES_UNSUPPORTED)
  }
}

/** The bot a new automation targets, once its own settings and event rules pass; null for a project's. */
export function requireCreatableAutomationBot(
  store: RuntimeStore | null,
  input: BotOwnedSettings & { bot?: AutomationBotTarget; on?: readonly AutomationEventTrigger[] },
  webhooks: { hearing(bot: Bot): Bot },
  pendingOfferBotId?: string
): Bot | null {
  if (!input.bot) {
    return null
  }
  const bot = requireAutomationBot(store, input.bot, pendingOfferBotId)
  const agent = botAutomationAgent(input.bot, bot)
  assertBotAutomationAgentExists(store, input.bot)
  assertNoBotOwnedSettings(input, agent)
  assertBotHearsEventTriggers(webhooks.hearing(bot), input.on)
  return bot
}

/** One of a bot's chats that takes mail, by its id from `orca bot chats`; null when it is gone.
 *  inThread: it answers a thread in one of the bot's apps. */
export type BotChatLookup = (
  bot: Bot,
  id: string,
  reportFor?: AutomationBotTarget
) => Promise<{ title: string | null; inThread?: boolean } | null>

export function botChatGone(botName: string, id: string): string {
  return `${botName} has no chat chat:${id} that takes mail, so pick one that \`orca bot chats --bot ${quotePosixDoubleQuotedUnlessPlain(botName)}\` lists.`
}

/** Whether an edit that names the same chat goes on answering in its thread: another place for the results
 *  ends a thread somebody chose for them, never the one a wait was made in. */
export function keepsThread(saved: AutomationBotTarget, next: AutomationBotTarget): boolean {
  const { homeIfGone, toConversation } = saved.chat ?? {}
  return Boolean(
    toConversation && (homeIfGone || isDeepStrictEqual(saved.resultsTo, next.resultsTo))
  )
}

/** A target that runs in a chosen chat, once that is one of the bot's chats that takes mail; saved
 *  with its title. An edit that keeps the saved chat is not checked again; one to new conversations drops it. */
export async function withCheckedBotChat(
  target: AutomationBotTarget | undefined,
  bot: Bot | null | undefined,
  lookup: BotChatLookup,
  saved?: AutomationBotTarget
): Promise<AutomationBotTarget | undefined> {
  if (target?.reportChatId) {
    if (target.runsIn !== 'new' || target.resultsTo !== 'chat' || target.letBotReact) {
      throw new Error('A report chat requires a new run and passive chat delivery.')
    }
    if (!bot || !(await lookup(bot, target.reportChatId, target))) {
      throw new Error(botChatGone(bot?.name ?? 'This bot', target.reportChatId))
    }
  }
  if (target?.chat && target.runsIn !== 'chat') {
    // A run in a new conversation each time names no chat.
    const rest = { ...target }
    delete rest.chat
    return rest
  }
  if (!target?.chat) {
    return target
  }
  const toThread = target.resultsTo === 'thread'
  if (
    saved?.chat &&
    target.botId === saved.botId &&
    target.chat.sessionId === saved.chat.sessionId &&
    (!toThread || saved.chat.toConversation)
  ) {
    // Clients can't send homeIfGone or toConversation, so the saved chat keeps the host's choice.
    const { toConversation, ...chat } = saved.chat
    const answersThere = toThread || keepsThread(saved, target)
    return {
      ...target,
      ...(toThread ? { resultsTo: 'chat' as const } : {}),
      chat: { ...chat, ...(answersThere ? { toConversation } : {}) }
    }
  }
  const { sessionId } = target.chat
  const chat = bot ? await lookup(bot, sessionId) : null
  if (!bot || !chat) {
    throw new Error(botChatGone(bot?.name ?? 'This bot', sessionId))
  }
  if (toThread && !chat.inThread) {
    throw new Error(
      `chat:${sessionId} answers no thread, so its results can't go to one. Pick a chat that does, or another --results-to.`
    )
  }
  return {
    ...target,
    // Saved the way a wait made in a thread is: the run's own answer goes to the chat's thread.
    ...(toThread ? { resultsTo: 'chat' as const } : {}),
    chat: {
      sessionId,
      ...(chat.title ? { title: chat.title } : {}),
      ...(target.chat.homeIfGone ? { homeIfGone: true as const } : {}),
      ...(toThread || target.chat.toConversation ? { toConversation: true as const } : {})
    }
  }
}
