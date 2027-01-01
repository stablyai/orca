// Ensures bot-owned automations can never configure a permission mode wider than their bot's setting.
import { isTuiAgent } from '#shared/agent-launch/catalog/tui-agent-config'
import type { AgentChatPermissionChoice } from '#shared/agent-launch/permissions/agent-chat-permission-mode'
import type {
  Automation,
  AutomationBotTarget,
  AutomationUpdateInput
} from '#shared/automations/automation-definition'
import type { AutomationEventTrigger } from '#shared/automation-event-triggers'
import { automationCanonicalLaunchSetup } from '#shared/automations/launch/automation-canonical-launch-setup'
import { automationArgumentChoices } from '#shared/automations/launch/automation-launch-choices'
import { applyAutomationLaunchSetupPatch } from '#shared/automations/launch/automation-launch-setup'
import type { AutomationLaunchSetup } from '#shared/automations/launch/automation-launch-types'
import type { Bot } from '#shared/bot-types'
import {
  automationConsumesExternalInput,
  botHasExternalAutomations,
  evaluateExternalReachAutoDowngrade,
  permissionModeExceedsCeiling,
  resolveEffectiveBotPermissionMode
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

function requestedAutomationPermissionMode(
  agentId: Automation['agentId'],
  setup: AutomationLaunchSetup
): AgentChatPermissionChoice | undefined {
  const fromArgs =
    isTuiAgent(agentId) && setup.agentArgs
      ? automationArgumentChoices(agentId, setup.agentArgs).sourceChoices.permissionMode
      : undefined
  return fromArgs ?? setup.launchPreferences?.permissionMode
}

function botAutomationEffectiveCeiling(input: {
  store: RuntimeStore
  bot: Bot
  agentId: Automation['agentId']
  on: readonly AutomationEventTrigger[] | undefined
  enabled: boolean
  imessageConnected: boolean
}): AgentChatPermissionChoice | null {
  const { store, bot, agentId, on, enabled, imessageConnected } = input
  const settings = store.getSettings()
  const declaredModes = botDeclaredPermissionModes(settings, agentId)
  const scopedBot = { ...bot, agent: agentId }
  const hadExternalAutoBefore = botHasExternalAutomations(bot.id, store.listAutomations())
  const willHaveExternalAuto =
    enabled && automationConsumesExternalInput({ on: on ? [...on] : undefined })
  // Creating/enabling a private bot's first external automation auto-downgrades the bot to ask, so
  // validate requested permission modes against the post-downgrade ceiling.
  const postPolicy =
    !hadExternalAutoBefore && willHaveExternalAuto
      ? evaluateExternalReachAutoDowngrade({
          previous: scopedBot,
          next: scopedBot,
          settings,
          declaredModes,
          previousContext: { hasExternalAutomations: false, imessageConnected },
          nextContext: { hasExternalAutomations: true, imessageConnected }
        })
      : null
  const effectiveBot = postPolicy?.downgraded
    ? { ...scopedBot, permissionMode: postPolicy.permissionMode }
    : scopedBot
  return resolveEffectiveBotPermissionMode(effectiveBot, settings, declaredModes)
}

/** Refuses creating a bot automation whose explicit permission mode is wider than its bot's setting. */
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
  const requested = requestedAutomationPermissionMode(agentId, setup)
  if (requested === undefined) {
    return
  }
  const ceiling = botAutomationEffectiveCeiling({
    store,
    bot,
    agentId,
    on,
    enabled: input.enabled ?? true,
    imessageConnected
  })
  if (permissionModeExceedsCeiling(requested, ceiling)) {
    throw new Error(AUTOMATION_WIDER_THAN_BOT_ERROR)
  }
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
  if (!bot || (!mutatesLaunch && !movedBot)) {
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
  const requested = requestedAutomationPermissionMode(agentId, nextSetup)
  if (requested === undefined) {
    return
  }
  const ceiling = botAutomationEffectiveCeiling({
    store,
    bot,
    agentId,
    on: patch.on ?? current.on,
    enabled: patch.enabled ?? current.enabled,
    imessageConnected
  })
  if (permissionModeExceedsCeiling(requested, ceiling)) {
    throw new Error(AUTOMATION_WIDER_THAN_BOT_ERROR)
  }
}
