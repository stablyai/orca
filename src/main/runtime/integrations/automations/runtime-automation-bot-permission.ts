// Ensures bot-owned automations can never configure a permission mode wider than their bot's setting.
import {
  isAgentChatPermissionMode,
  newChatPermissionMode,
  type AgentChatPermissionChoice
} from '#shared/agent-launch/permissions/agent-chat-permission-mode'
import type {
  Automation,
  AutomationBotTarget,
  AutomationUpdateInput
} from '#shared/automations/automation-definition'
import type { AutomationEventTrigger } from '#shared/automation-event-triggers'
import { automationCanonicalLaunchSetup } from '#shared/automations/launch/automation-canonical-launch-setup'
import { applyAutomationLaunchSetupPatch } from '#shared/automations/launch/automation-launch-setup'
import type { Bot } from '#shared/bot-types'
import {
  automationConsumesExternalInput,
  automationExplicitPermissionMode,
  botHasExternalAutomations,
  evaluateExternalReachAutoDowngrade,
  permissionModeExceedsCeiling,
  resolveEffectiveBotPermissionMode,
  resolveSafeApprovalPermissionMode
} from '#shared/bots/permissions/bot-external-reach-policy'
import { botDeclaredPermissionModes } from '../../../bots/bot-permission-mode'
import type { RuntimeStore } from '../../construction/runtime-store-contract'
import type {
  RuntimeAutomationCreateInput,
  RuntimeAutomationUpdateInput
} from './runtime-automation-run-context'
import { botAutomationAgent } from './runtime-automation-target'

const AUTOMATION_WIDER_THAN_BOT_ERROR =
  "An automation's permission mode cannot be wider than its bot's permission mode."

/** Computes the bot's own effective permission ceiling (always anchored to `bot.agent` so a cross-agent
 *  `agentSetup` override can never widen permissions past the bot's own setting or bypass Ask with a no-approval agent). */
function assertBotAutomationPermissionWithinCeiling(input: {
  store: RuntimeStore
  bot: Bot
  agentId: Automation['agentId']
  on: readonly AutomationEventTrigger[] | undefined
  enabled: boolean
  imessageConnected: boolean
  requested: AgentChatPermissionChoice | undefined
}): void {
  const { store, bot, agentId, on, enabled, imessageConnected, requested } = input
  const settings = store.getSettings()
  const botDeclaredModes = botDeclaredPermissionModes(settings, bot.agent)
  const hadExternalAutoBefore = botHasExternalAutomations(bot.id, store.listAutomations())
  const willHaveExternalAuto =
    enabled && automationConsumesExternalInput({ on: on ? [...on] : undefined })
  // Creating/enabling a private bot's first external automation auto-downgrades the bot to ask, so
  // validate requested permission modes and cross-agent setups against the post-downgrade ceiling.
  const postPolicy =
    !hadExternalAutoBefore && willHaveExternalAuto
      ? evaluateExternalReachAutoDowngrade({
          previous: bot,
          next: bot,
          settings,
          declaredModes: botDeclaredModes,
          previousContext: { hasExternalAutomations: false, imessageConnected },
          nextContext: { hasExternalAutomations: true, imessageConnected }
        })
      : null
  const effectiveBot = postPolicy?.downgraded
    ? { ...bot, permissionMode: postPolicy.permissionMode }
    : bot
  const botCeiling = resolveEffectiveBotPermissionMode(effectiveBot, settings, botDeclaredModes)
  if (agentId !== bot.agent && botCeiling !== null && botCeiling !== 'full-access') {
    const agentDeclaredModes = botDeclaredPermissionModes(settings, agentId)
    const mapped = isAgentChatPermissionMode(botCeiling)
      ? newChatPermissionMode(agentId, botCeiling, agentDeclaredModes)
      : null
    const safeMode = resolveSafeApprovalPermissionMode(agentId, agentDeclaredModes)
    const supportsWithinCeiling =
      (mapped !== null && !permissionModeExceedsCeiling(mapped, botCeiling)) ||
      (safeMode !== null && !permissionModeExceedsCeiling(safeMode, botCeiling))
    if (!supportsWithinCeiling) {
      throw new Error(AUTOMATION_WIDER_THAN_BOT_ERROR)
    }
  }
  if (requested !== undefined && permissionModeExceedsCeiling(requested, botCeiling)) {
    throw new Error(AUTOMATION_WIDER_THAN_BOT_ERROR)
  }
}

/** Refuses creating a bot automation whose explicit permission mode or cross-agent setup is wider than its bot's setting. */
export function assertBotAutomationCreatePermission(
  store: RuntimeStore,
  bot: Bot,
  botTarget: AutomationBotTarget,
  on: readonly AutomationEventTrigger[] | undefined,
  input: Pick<RuntimeAutomationCreateInput, 'launchSetupPatch' | 'extraAgentArgs' | 'enabled'>,
  imessageConnected = false
): void {
  const agentId = botAutomationAgent(botTarget, bot)
  const setup = applyAutomationLaunchSetupPatch({
    agentId,
    launchSetupPatch: input.launchSetupPatch,
    extraAgentArgs: input.extraAgentArgs
  })
  assertBotAutomationPermissionWithinCeiling({
    store,
    bot,
    agentId,
    on,
    enabled: input.enabled ?? true,
    imessageConnected,
    requested: automationExplicitPermissionMode(setup, agentId)
  })
}

/** Refuses editing a bot automation's launch setup (or retargeting it) to a permission wider than its bot's setting.
 *  Unrelated edits (prompt, schedule, name, enabled) on a legacy automation with stale saved permissions are allowed
 *  and remain clamped to the bot's setting at launch time. */
export function assertBotAutomationUpdatePermission(
  store: RuntimeStore,
  current: Automation & { bot: AutomationBotTarget },
  bot: Bot | undefined,
  updates: Pick<RuntimeAutomationUpdateInput, 'launchSetupPatch' | 'extraAgentArgs'>,
  patch: AutomationUpdateInput,
  imessageConnected = false
): void {
  const mutatesLaunch =
    updates.launchSetupPatch !== undefined || updates.extraAgentArgs !== undefined
  const movedBot = patch.bot !== undefined && patch.bot.botId !== current.bot.botId
  const changedAgent = patch.agentId !== undefined && patch.agentId !== current.agentId
  if (!bot || (!mutatesLaunch && !movedBot && !changedAgent)) {
    return
  }
  const agentId = patch.agentId ?? current.agentId
  const nextSetup = mutatesLaunch
    ? applyAutomationLaunchSetupPatch(
        {
          agentId,
          launchSetupPatch: patch.launchSetupPatch,
          extraAgentArgs: patch.extraAgentArgs
        },
        current
      )
    : automationCanonicalLaunchSetup(current)
  assertBotAutomationPermissionWithinCeiling({
    store,
    bot,
    agentId,
    on: patch.on ?? current.on,
    enabled: patch.enabled ?? current.enabled,
    imessageConnected,
    requested: automationExplicitPermissionMode(nextSetup, agentId)
  })
}
