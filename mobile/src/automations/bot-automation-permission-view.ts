// Shared Mobile permission view-model and notes derived from resolveBotAutomationPermission.
import {
  isAgentChatPermissionMode,
  type AgentChatPermissionMode
} from '../../../src/shared/agent-launch/permissions/agent-chat-permission-mode'
import {
  agentChatPermissionModes,
  chatAsksNoApprovals
} from '../../../src/shared/agent-launch/permissions/agent-chat-permission-support'
import { EVENT_ONLY_SCHEDULE } from '../../../src/shared/automation-event-triggers'
import type { AutomationBotTarget as BotTarget } from '../../../src/shared/automations/automation-definition'
import {
  resolveBotAutomationPermission,
  type BotAutomationPermissionResolution
} from '../../../src/shared/automations/bot-automation-permission'
import type { Bot } from '../../../src/shared/bot-types'
import { botAgentLabel } from '../bots/mobile-bot-sheet-copy'
import { mobilePermissionModeCopy } from '../bots/mobile-permission-mode-copy'
import type { Translate } from '../i18n/mobile-i18n'

export type MobileBotPermissionView = {
  resolution: BotAutomationPermissionResolution
  offeredPermissions: readonly AgentChatPermissionMode[]
  selectedId: string
  downgradedFrom: AgentChatPermissionMode | null
  blockedRequestedMode: AgentChatPermissionMode | null
  noApprovals: boolean
  invalidDisplay: string | null
  ineligibleBlocked: boolean
  blockedByNoApprovals: boolean
}

export function resolveMobileBotPermissionView(input: {
  target: BotTarget
  bot: Pick<Bot, 'launch' | 'permissionMode'> & { agent: string }
  eventsOnly?: boolean
  hasEvents?: boolean
  isOnce?: boolean
  sameAsBotId: string
}): MobileBotPermissionView {
  const resolution = resolveBotAutomationPermission(
    {
      dtstart: input.eventsOnly ? EVENT_ONLY_SCHEDULE.dtstart : 1,
      ...(input.hasEvents
        ? { on: [{ id: 'event', source: 'slack' as const, event: 'message' as const }] }
        : {}),
      ...(input.isOnce ? { once: {} } : {}),
      bot: input.target
    },
    input.bot
  )
  const agentSupport = agentChatPermissionModes(resolution.agent)
  const offeredPermissions: readonly AgentChatPermissionMode[] = agentSupport
    ? agentSupport.modes
    : ['full-access']
  const downgradedFrom = resolution.kind === 'override' ? resolution.downgradedFrom : null
  const blockedRequestedMode =
    resolution.kind === 'blocked' && resolution.reason === 'no-approval-agent'
      ? (resolution.requestedMode ?? null)
      : null
  const selectedId =
    resolution.kind === 'inherited'
      ? input.sameAsBotId
      : resolution.kind === 'override' && downgradedFrom === null
        ? resolution.effectiveMode
        : ''
  const invalidDisplay =
    resolution.kind === 'invalid'
      ? resolution.displayValue
      : resolution.kind === 'blocked' && resolution.reason === 'invalid-no-approval-agent'
        ? (resolution.displayValue ?? '[invalid]')
        : null
  return {
    resolution,
    offeredPermissions,
    selectedId,
    downgradedFrom,
    blockedRequestedMode,
    noApprovals: chatAsksNoApprovals(resolution.agent),
    invalidDisplay,
    ineligibleBlocked: resolution.kind === 'blocked' && resolution.reason === 'ineligible',
    blockedByNoApprovals:
      resolution.kind === 'blocked' &&
      (resolution.reason === 'no-approval-agent' ||
        resolution.reason === 'invalid-no-approval-agent')
  }
}

export function mobileBotPermissionCopy(input: {
  view: MobileBotPermissionView
  botName: string
  botPermissionMode: string | undefined
  permissionEligible: boolean
  sameAsBotId: string
  t: Translate
}) {
  const { view, botName: name, botPermissionMode, permissionEligible, sameAsBotId, t } = input
  const effectiveAgent = view.resolution.agent
  const botModeLabel =
    botPermissionMode && isAgentChatPermissionMode(botPermissionMode)
      ? mobilePermissionModeCopy(effectiveAgent, botPermissionMode, t).label
      : null
  const choices = [
    {
      id: sameAsBotId,
      label: t('automations.botTarget.permissionInherit', 'Same as {{name}}', { name }),
      description: botModeLabel
        ? t(
            'automations.botTarget.permissionInheritDetail',
            'Uses {{name}}’s permission ({{mode}}).',
            {
              name,
              mode: botModeLabel
            }
          )
        : t(
            'automations.botTarget.permissionInheritDefaultDetail',
            'Uses {{name}}’s current permission.',
            { name }
          )
    },
    ...view.offeredPermissions.map((mode) => ({
      id: mode,
      ...mobilePermissionModeCopy(effectiveAgent, mode, t)
    }))
  ]
  const clearReason =
    view.invalidDisplay !== null
      ? t(
          'automations.botTarget.permissionInvalidStored',
          'Unrecognized saved permission override ({{value}}). Runs are restricted until you clear it.',
          { value: view.invalidDisplay }
        )
      : view.ineligibleBlocked
        ? t(
            'automations.botTarget.permissionClearBeforeChange',
            'Clear the permission override before switching to a chat, adding events, or removing the schedule.'
          )
        : null
  const downgradedNote =
    view.resolution.kind === 'override' && view.downgradedFrom !== null
      ? t(
          'automations.botTarget.permissionDowngraded',
          'Saved override ({{requested}}) is not supported by {{agent}}. Runs use {{effective}} instead.',
          {
            requested: mobilePermissionModeCopy(effectiveAgent, view.downgradedFrom, t).label,
            agent: botAgentLabel(effectiveAgent),
            effective: mobilePermissionModeCopy(effectiveAgent, view.resolution.effectiveMode, t)
              .label
          }
        )
      : null
  const noApprovalNote = view.blockedByNoApprovals
    ? t(
        'automations.botTarget.permissionNoApprovalAgentWarning',
        '{{agent}} asks no approvals, so restrictive overrides will block runs. Clear the override or switch agents.',
        { agent: botAgentLabel(effectiveAgent) }
      )
    : view.noApprovals && permissionEligible
      ? t(
          'automations.botTarget.permissionNoApprovalAgentHint',
          '{{agent}} asks no approvals and runs with every tool it has.',
          { agent: botAgentLabel(effectiveAgent) }
        )
      : null
  return { choices, clearReason, downgradedNote, noApprovalNote }
}
