// Enforces the bot/automation permission ceiling on existing chats before delivering automation runs.
import {
  AGENT_CHAT_PERMISSION_MODE_OPTION_ID,
  type AgentChatPermissionChoice,
  type AgentChatPermissionMode,
  type NewChatPermissionSettings
} from '#shared/agent-launch/permissions/agent-chat-permission-mode'
import type { AgentJournalMessageItem } from '#shared/agent-session/journal/agent-session-journal-types'
import { computeAgentSessionPayloadFingerprint } from '#shared/agent-session/lifecycle/operations/agent-session-mutation-envelope'
import type { Automation } from '#shared/automations/automation-definition'
import type { Bot } from '#shared/bot-types'
import {
  automationExplicitPermissionMode,
  permissionModeExceedsCeiling,
  resolveBotAutomationPermissionMode,
  resolveEffectiveBotPermissionMode,
  resolveExistingChatAutomationPermission
} from '#shared/bots/permissions/bot-external-reach-policy'
import { botDeclaredPermissionModes } from '../bot-permission-mode'
import { requireStructuredHost } from '../hosts/bot-structured-host'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { mintAgentSessionOperationId } from '../../runtime/orchestration/mailbox/structured-pointer/structured-pointer-operation-id'

export type BotAutomationPermissionContext = {
  /** Explicit per-automation permission mode, if configured (never wider than the bot's setting). */
  explicitPermissionMode?: AgentChatPermissionChoice
  /** Original bot agent when a cross-agent `agentSetup` overrides `bot.agent` for an automation run. */
  ceilingAgent?: Bot['agent']
}

type QueuedAutomationPermissionSource = {
  getSettings(): NewChatPermissionSettings
  listBots(): readonly Bot[]
  listAutomations(): readonly Automation[]
  getRecord(sessionId: string): { provider: string; permissionMode?: string } | null
}

function narrowerPermissionChoice(
  first: AgentChatPermissionChoice | undefined,
  second: AgentChatPermissionChoice | undefined
): AgentChatPermissionChoice | undefined {
  if (first === undefined) {
    return second
  }
  if (second === undefined) {
    return first
  }
  return permissionModeExceedsCeiling(first, second) ? second : first
}

/** Pure in-lock check for queued/dispatching automation turns: returns the mode that must be applied
 *  before dispatch if the chat widened above the bot/automation ceiling, or `null` if already safe.
 *  Fails closed (`mode: 'unsupported'`) if an automation run's bot/session ceiling cannot be established. */
export function requiredAutomationChatPermissionMode(
  source: QueuedAutomationPermissionSource,
  sessionId: string,
  body: {
    origin?: AgentJournalMessageItem['origin']
    automationRun?: {
      automation: { id: string; bot?: { botId: string } }
      botId?: string
      explicitPermissionMode?: AgentChatPermissionChoice
      ceilingAgent?: Bot['agent']
    }
  },
  fallbackBotId?: string
): { botId: string; mode: AgentChatPermissionMode | 'unsupported' } | null {
  if (body.origin !== 'automation-run' && !body.automationRun) {
    return null
  }
  const automation = body.automationRun
    ? source.listAutomations().find((entry) => entry.id === body.automationRun?.automation.id)
    : undefined
  const botId =
    automation?.bot?.botId ??
    body.automationRun?.botId ??
    body.automationRun?.automation.bot?.botId ??
    fallbackBotId
  const bot = botId ? source.listBots().find((entry) => entry.id === botId) : undefined
  const record = source.getRecord(sessionId)
  if (!bot || !record) {
    return { botId: botId ?? 'unknown', mode: 'unsupported' }
  }
  const settings = source.getSettings()
  const liveExplicit = automation
    ? automationExplicitPermissionMode(automation, bot.agent)
    : undefined
  const explicitPermissionMode = narrowerPermissionChoice(
    liveExplicit,
    body.automationRun?.explicitPermissionMode
  )
  const ceilingAgent = body.automationRun?.ceilingAgent
  const ceilingBot =
    ceilingAgent && ceilingAgent !== bot.agent ? { ...bot, agent: ceilingAgent } : undefined
  const required = resolveExistingChatAutomationPermission({
    bot,
    ceilingBot,
    chatAgent: record.provider,
    chatPermissionMode: record.permissionMode,
    explicitPermissionMode,
    settings,
    declaredModes: botDeclaredPermissionModes(settings, record.provider),
    botDeclaredModes: botDeclaredPermissionModes(settings, bot.agent),
    ceilingDeclaredModes: ceilingBot
      ? botDeclaredPermissionModes(settings, ceilingBot.agent)
      : undefined
  })
  if (required === null || record.permissionMode === required) {
    return null
  }
  return { botId: bot.id, mode: required }
}

type ExistingChatPermissionHost = {
  deps: {
    store: {
      readOnly?: boolean
      deletedChats: { hasSession(sessionId: string): boolean }
      isSessionUnreadable(sessionId: string): boolean
      getRecord(sessionId: string): {
        provider: string
        permissionMode?: string
        lease: { runtimeFence: number | null }
      } | null
    }
  }
  mutations: {
    setOption(
      caller: { callerKey: string },
      params: {
        envelope: {
          sessionId: string
          clientOperationId: string
          expectedRuntimeFence: number | null
          payloadFingerprint: string
        }
        key: string
        value: string
      }
    ): Promise<{ ok: boolean }>
  }
}

const EXISTING_CHAT_PERMISSION_ERROR =
  "Could not apply the bot's permission mode to this chat before running the automation."

/** Ensures an existing chat does not exceed the bot/automation permission ceiling before delivery. */
export async function enforceExistingChatAutomationPermission(
  runtime: OrcaRuntimeService | null,
  bot: Bot,
  sessionId: string,
  permission?: BotAutomationPermissionContext,
  override?: {
    host: () => Promise<ExistingChatPermissionHost>
    getSettings: () => NewChatPermissionSettings
  }
): Promise<void> {
  if (!override && !runtime) {
    throw new Error(EXISTING_CHAT_PERMISSION_ERROR)
  }
  const settings = override
    ? override.getSettings()
    : runtime!.parts.host.requireStore().getSettings()
  const botDeclaredModes = botDeclaredPermissionModes(settings, bot.agent)
  const ceilingBot =
    permission?.ceilingAgent && permission.ceilingAgent !== bot.agent
      ? { ...bot, agent: permission.ceilingAgent }
      : undefined
  const ceilingDeclaredModes = ceilingBot
    ? botDeclaredPermissionModes(settings, ceilingBot.agent)
    : undefined
  const runCeiling =
    resolveBotAutomationPermissionMode({
      bot,
      ceilingBot,
      explicitPermissionMode: permission?.explicitPermissionMode,
      settings,
      declaredModes: botDeclaredModes,
      ceilingDeclaredModes
    }) ?? resolveEffectiveBotPermissionMode(bot, settings, botDeclaredModes)
  // Full access (or no resolvable ceiling) imposes no narrower requirement on existing chats.
  if (runCeiling === null || runCeiling === 'full-access') {
    return
  }
  const host = override ? await override.host() : await requireStructuredHost(runtime!)
  const { store } = host.deps
  const record =
    store.deletedChats.hasSession(sessionId) || store.isSessionUnreadable(sessionId)
      ? null
      : store.getRecord(sessionId)
  if (!record) {
    throw new Error(EXISTING_CHAT_PERMISSION_ERROR)
  }
  const requiredMode = resolveExistingChatAutomationPermission({
    bot,
    ceilingBot,
    chatAgent: record.provider,
    chatPermissionMode: record.permissionMode,
    explicitPermissionMode: permission?.explicitPermissionMode,
    settings,
    declaredModes: botDeclaredPermissionModes(settings, record.provider),
    botDeclaredModes,
    ceilingDeclaredModes
  })
  if (requiredMode === null || record.permissionMode === requiredMode) {
    return
  }
  if (requiredMode === 'unsupported' || store.readOnly) {
    throw new Error(EXISTING_CHAT_PERMISSION_ERROR)
  }
  const fields = { key: AGENT_CHAT_PERMISSION_MODE_OPTION_ID, value: requiredMode }
  const result = await host.mutations.setOption(
    { callerKey: `bot:${bot.id}` },
    {
      envelope: {
        sessionId,
        clientOperationId: mintAgentSessionOperationId(Date.now()),
        expectedRuntimeFence: record.lease.runtimeFence,
        payloadFingerprint: computeAgentSessionPayloadFingerprint({
          method: 'agentSession.setOption',
          sessionId,
          fields
        })
      },
      ...fields
    }
  )
  if (!result.ok) {
    throw new Error(EXISTING_CHAT_PERMISSION_ERROR)
  }
}
