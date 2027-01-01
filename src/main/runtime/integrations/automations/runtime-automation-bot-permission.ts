// Enforces owner authorization for bot-owned automation permission overrides at create and update time.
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
  permissionModeExceedsCeiling,
  resolveBotAutomationPermissionMode,
  resolveEffectiveBotPermissionMode
} from '#shared/bots/permissions/bot-external-reach-policy'
import { botDeclaredPermissionModes } from '../../../bots/bot-permission-mode'
import type { RuntimeStore } from '../../construction/runtime-store-contract'
import type {
  RuntimeAutomationCreateInput,
  RuntimeAutomationUpdateInput
} from './runtime-automation-run-context'
import { botAutomationAgent } from './runtime-automation-target'

const OWNER_ONLY_PERMISSION_ESCALATION_ERROR =
  "Only the owner can set an automation's permission mode higher than the bot's permission mode."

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

function botAutomationCeiling(
  store: RuntimeStore,
  bot: Bot,
  agentId: Automation['agentId'],
  on: readonly AutomationEventTrigger[] | undefined
): AgentChatPermissionChoice | null {
  const settings = store.getSettings()
  const declaredModes = botDeclaredPermissionModes(settings, agentId)
  const scopedBot = { ...bot, agent: agentId }
  return (
    resolveBotAutomationPermissionMode({
      bot: scopedBot,
      externalInput: automationConsumesExternalInput({ on: on ? [...on] : undefined }),
      settings,
      declaredModes
    }) ?? resolveEffectiveBotPermissionMode(scopedBot, settings, declaredModes)
  )
}

function withPermissionOverrideAuthorization(
  target: AutomationBotTarget,
  authorized: boolean
): AutomationBotTarget {
  const { permissionOverrideAuthorized: _prev, ...rest } = target
  return authorized ? { ...rest, permissionOverrideAuthorized: true } : rest
}

/** Validates and stamps host-only owner permission authorization for a newly created bot automation. */
export function resolveBotAutomationCreatePermission(
  store: RuntimeStore,
  bot: Bot,
  botTarget: AutomationBotTarget,
  on: readonly AutomationEventTrigger[] | undefined,
  input: Pick<
    RuntimeAutomationCreateInput,
    'launchSetupPatch' | 'extraAgentArgs' | 'ownerAuthorizedPermission'
  >
): AutomationBotTarget {
  const agentId = botAutomationAgent(botTarget, bot)
  const setup = applyAutomationLaunchSetupPatch({
    agentId,
    launchSetupPatch: input.launchSetupPatch,
    extraAgentArgs: input.extraAgentArgs
  })
  const requested = requestedAutomationPermissionMode(agentId, setup)
  if (requested === undefined) {
    return withPermissionOverrideAuthorization(botTarget, false)
  }
  if (input.ownerAuthorizedPermission === true) {
    return withPermissionOverrideAuthorization(botTarget, true)
  }
  const ceiling = botAutomationCeiling(store, bot, agentId, on)
  if (permissionModeExceedsCeiling(requested, ceiling)) {
    throw new Error(OWNER_ONLY_PERMISSION_ESCALATION_ERROR)
  }
  return withPermissionOverrideAuthorization(botTarget, false)
}

/** Validates and updates host-only owner permission authorization when a bot automation is edited. */
export function resolveBotAutomationUpdatePermission(
  store: RuntimeStore,
  current: Automation & { bot: AutomationBotTarget },
  bot: Bot | undefined,
  updates: Pick<
    RuntimeAutomationUpdateInput,
    'launchSetupPatch' | 'extraAgentArgs' | 'ownerAuthorizedPermission'
  >,
  patch: AutomationUpdateInput
): void {
  const mutatesLaunch =
    updates.launchSetupPatch !== undefined || updates.extraAgentArgs !== undefined
  const movedBot = patch.bot !== undefined && patch.bot.botId !== current.bot.botId
  const nextOn = patch.on ?? current.on
  const addedExternalTrigger =
    patch.on !== undefined &&
    automationConsumesExternalInput({ on: nextOn }) &&
    !automationConsumesExternalInput(current)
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
  const baseTarget = patch.bot ?? current.bot
  if (requested === undefined) {
    if (baseTarget.permissionOverrideAuthorized) {
      patch.bot = withPermissionOverrideAuthorization(baseTarget, false)
    }
    return
  }
  if (updates.ownerAuthorizedPermission === true) {
    if (mutatesLaunch || current.bot.permissionOverrideAuthorized) {
      patch.bot = withPermissionOverrideAuthorization(baseTarget, true)
    }
    return
  }
  if (!mutatesLaunch && !movedBot && !addedExternalTrigger) {
    return
  }
  if (bot) {
    const ceiling = botAutomationCeiling(store, bot, agentId, nextOn)
    if (permissionModeExceedsCeiling(requested, ceiling)) {
      throw new Error(OWNER_ONLY_PERMISSION_ESCALATION_ERROR)
    }
  }
  if (mutatesLaunch || movedBot || addedExternalTrigger) {
    patch.bot = withPermissionOverrideAuthorization(baseTarget, false)
  }
}
