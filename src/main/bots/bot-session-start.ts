// What a new chat in a bot's Home (or explicit workspace/workingDirectory target) starts with.
import { randomUUID } from 'node:crypto'
import {
  AGENT_CHAT_PERMISSION_MODE_OPTION_ID,
  newChatPermissionMode
} from '../../shared/agent-launch/permissions/agent-chat-permission-mode'
import type { Bot, BotAgent } from '../../shared/bot-types'
import { opensHostTab } from '../../shared/bots/bot-acts-for'
import { botOnSetup } from '../../shared/bots/bot-agent-setup'
import type { InProcessCreateOptions } from '../native-chat/agent-session-wire/acquisition/structured-agent-session-create-options'
import { supportedStructuredSeedOptions } from '../runtime/agent-session/installation/structured-agent-runtime-metadata'
import { closeStructuredAgentSessionChild } from '../runtime/agent-session/lifecycle/structured-agent-session-close'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import type { BotConversationActsFor } from '../runtime/orchestration/db/bot-requests/bot-conversation-acts-for-store'
import { mintAgentSessionOperationId } from '../runtime/orchestration/mailbox/structured-pointer/structured-pointer-operation-id'
import { createBackgroundStructuredAgentSession } from '../runtime/rpc/methods/structured-agent-session-create-background'
import { createStructuredAgentSessionForWorktree } from '../runtime/rpc/methods/structured-sessions/creation/structured-agent-session-create'
import { botMessageBody, type BotRunFields } from './bot-run-message-body'
import { BotSessionRefusedError } from './bot-session-refused-error'
import {
  assertPhysicalHomeWorkingDirectory,
  matchesBotSessionTarget,
  validateBotSessionTarget,
  type BotSessionTarget
} from './bot-session-target'
import { botStartOptions } from './bot-start-options'
import { botStructuredHost, requireStructuredHost } from './bot-structured-host'
import { actsForTabPerson } from './team-share/teammate-rules'

export { botMessageBody, type BotRunFields } from './bot-run-message-body'
export {
  botWorkspaceSelector,
  matchesBotSessionTarget,
  normalizeBotWorkingDirectory,
  validateBotSessionTarget,
  type BotSessionTarget,
  type BotTargetValidationOptions
} from './bot-session-target'
export { requireStructuredHost }

export type BotSessionStart = BotSessionTarget & {
  sessionId?: string
  message?: { text: string; clientMessageId: string; run?: BotRunFields }
  /** Background work that cancels instead of installing the host once it is shutting down. */
  refuseDuringShutdown?: true
} & (
    | {
        background: true
        /** Whom the conversation acts for, recorded before it starts; unrecorded, its first message says. */
        actsFor?: BotConversationActsFor
      }
    // A chat with a tab names whom it acts for before it starts, which names whose tab it is.
    | { background?: undefined; actsFor: BotConversationActsFor }
  ) &
  InProcessCreateOptions

export type BotSessionTargetPreflightRuntime = {
  bots: Pick<OrcaRuntimeService['bots'], 'list'> &
    Partial<Pick<OrcaRuntimeService['bots'], 'isDeleting'>>
  resolveRuntimeFileTarget: (
    selector: string
  ) => Promise<{ worktree: { id: string; path: string } }>
  getStructuredAgentSessionCreateSupport: (
    place: string,
    agent: BotAgent,
    options?: { workingDirectory?: string }
  ) => Promise<{ supported: boolean; reason?: string }>
}

/** Resolves and validates a bot session target's workspace selector and provider support before mutating existing chats. */
export async function preflightBotSessionTarget(
  runtime: BotSessionTargetPreflightRuntime,
  bot: Bot,
  target: BotSessionTarget | undefined,
  botsRoot?: string
): Promise<{ worktree: string; workingDirectory?: string; resolvedWorkspaceId: string }> {
  if (runtime.bots.isDeleting?.(bot.id)) {
    throw new Error('bot_not_found')
  }
  const allBots = runtime.bots.list()
  const initial = validateBotSessionTarget(bot, target, {
    allBots,
    botsRoot,
    deferHomeDirectoryCheck: true
  })
  const resolvedTarget = await runtime.resolveRuntimeFileTarget(initial.worktree)
  const resolvedWorkspaceId = resolvedTarget.worktree.id
  const resolvedWorkspacePath = resolvedTarget.worktree.path
  const validated = validateBotSessionTarget(bot, target, {
    allBots,
    botsRoot,
    resolvedWorkspaceId,
    resolvedWorkspacePath,
    deferHomeDirectoryCheck: true
  })
  await assertPhysicalHomeWorkingDirectory(bot, validated.worktree, validated.workingDirectory, {
    allBots,
    botsRoot,
    resolvedWorkspaceId,
    resolvedWorkspacePath
  })
  const support = await runtime.getStructuredAgentSessionCreateSupport(
    validated.worktree,
    bot.agent,
    { workingDirectory: validated.workingDirectory }
  )
  if (!support.supported) {
    throw new Error('structured_agent_session_unsupported')
  }
  return { ...validated, resolvedWorkspaceId }
}

/** A new native chat in the bot's home (or `input` target), through native chat's own create, on
 *  the bot's agent (and its model, options and permission override, if any); launch adds the preamble.
 *  A `background` one (a thread's or a run's) gets no tab; nor does one a teammate started (`opensHostTab`). */
export async function startBotSession(
  runtime: OrcaRuntimeService,
  bot: Bot,
  input: BotSessionStart
): Promise<string> {
  if (runtime.bots?.isDeleting?.(bot.id)) {
    throw new Error('bot_not_found')
  }
  const listedBots = runtime.bots?.list?.()
  const listedBeforeStart = listedBots?.some((entry) => entry.id === bot.id) === true
  const isBotDeletedOrDeleting = (): boolean =>
    runtime.bots?.isDeleting?.(bot.id) === true ||
    (listedBeforeStart && !runtime.bots?.list?.().some((entry) => entry.id === bot.id))
  const allBots = listedBots ?? [bot]
  const prelim = validateBotSessionTarget(bot, input, { allBots, deferHomeDirectoryCheck: true })
  const resolvedTarget = await runtime.resolveRuntimeFileTarget?.(prelim.worktree).catch(() => null)
  const resolvedWorkspaceId = resolvedTarget?.worktree.id
  const resolvedWorkspacePath = resolvedTarget?.worktree.path
  const { worktree, workingDirectory } = validateBotSessionTarget(bot, input, {
    allBots,
    deferHomeDirectoryCheck: true,
    ...(resolvedWorkspaceId ? { resolvedWorkspaceId } : {}),
    ...(resolvedWorkspacePath ? { resolvedWorkspacePath } : {})
  })
  await assertPhysicalHomeWorkingDirectory(bot, worktree, workingDirectory, {
    allBots,
    ...(resolvedWorkspaceId ? { resolvedWorkspaceId } : {}),
    ...(resolvedWorkspacePath ? { resolvedWorkspacePath } : {})
  })
  if (isBotDeletedOrDeleting()) {
    throw new Error('bot_not_found')
  }
  const sessionId = input.sessionId ?? randomUUID()
  if (input.actsFor) {
    runtime.getOrchestrationDb().recordBotConversationActsFor(sessionId, input.actsFor)
  }
  const permissionMode = bot.permissionMode && newChatPermissionMode(bot.agent, bot.permissionMode)
  // A model the agent no longer lists still goes through: the agent's own failure names it, as for any chat.
  const settings = () => runtime.requireStore().getSettings()
  const saved = botStartOptions(settings, bot, input.background === true)
  const launch = supportedStructuredSeedOptions(bot.agent, saved)
  const dropped = Object.keys(saved).filter((key) => !(key in launch))
  if (dropped.length) {
    console.warn(
      `[bots] ${bot.agent} no longer offers ${dropped.join(', ')}; starting without them`
    )
  }
  const options = {
    ...launch,
    ...(permissionMode ? { [AGENT_CHAT_PERMISSION_MODE_OPTION_ID]: permissionMode } : {})
  }
  const host = botStructuredHost(runtime, input.refuseDuringShutdown)
  // A chat the owner made in a teammate's workspace is listed there, as theirs are: no host tab.
  const create =
    input.background ||
    input.actsFor?.listHolder !== undefined ||
    !opensHostTab(input.actsFor?.actsFor)
      ? createBackgroundStructuredAgentSession
      : createStructuredAgentSessionForWorktree
  const created = await create({
    runtime,
    ensureHost: host,
    caller: { callerKey: `bot:${bot.id}` },
    envelope: {
      sessionId,
      clientOperationId: mintAgentSessionOperationId(Date.now()),
      expectedRuntimeFence: null,
      payloadFingerprint: ''
    },
    worktree,
    botId: bot.id,
    ...(workingDirectory ? { workingDirectory } : {}),
    agent: bot.agent,
    // Whom it acts for names its tab's person; background work has none.
    person: input.background ? 'no-one' : actsForTabPerson(bot, input.actsFor.actsFor),
    // A picked model replaces the default selection, so a default effort for another model never rides along.
    // Background work always replaces it: the chat defaults hold the owner's last pick in any chat.
    ...(launch.model || input.background
      ? { optionsMode: 'replace-model-selection' as const }
      : {}),
    ...(Object.keys(options).length || input.background ? { options } : {}),
    ...(input.message
      ? {
          firstMessage: {
            clientMessageId: input.message.clientMessageId,
            body: botMessageBody(input.message.text, input.message.run)
          }
        }
      : {}),
    userConversationName: input.userConversationName,
    beforeFirstMessage: input.beforeFirstMessage,
    beforeDelivery: input.beforeDelivery,
    atRest: true,
    activate: false
  })
  // An at-rest chat whose tab was unconfirmed still exists, and showing it publishes the tab again;
  // a first message would stay undelivered, so that start fails.
  if (!created.ok) {
    const existing = input.message ? null : (await host()).deps.store.getConversation(sessionId)
    if (
      !existing ||
      !matchesBotSessionTarget(
        existing,
        bot,
        { worktree, workingDirectory },
        {
          allBots,
          ...(resolvedWorkspaceId ? { resolvedWorkspaceId } : {})
        }
      )
    ) {
      throw new BotSessionRefusedError(bot.agent, created.refusal)
    }
  }
  if (isBotDeletedOrDeleting()) {
    await closeBotSession(runtime, sessionId).catch(() => {})
    throw new Error('bot_delete_in_progress')
  }
  return sessionId
}

/** Stops a bot's conversation and removes its tab; its history stays. */
export const closeBotSession = (runtime: OrcaRuntimeService, sessionId: string) =>
  closeStructuredAgentSessionChild(sessionId, { runtime })

/** The bot as a chat on `agent` runs it: another agent starts on its own defaults, since the bot's
 *  launch belongs to its agent. */
export function botOnAgent(bot: Bot, agent: BotAgent | undefined): Bot {
  return agent && agent !== bot.agent ? botOnSetup(bot, { agent }) : bot
}
