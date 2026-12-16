// @protected-copy scope=file
// Independent permission override for scheduled bot automations running in a new conversation.
import { AlertTriangle } from 'lucide-react'
import { Button } from '@/components/ui/button'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from '@/components/ui/select'
import { SecuritySurface } from '@/components/ui/security-surface'
import {
  NATIVE_CHAT_PERMISSION_MODE_ICONS,
  nativeChatPermissionModeDescription,
  nativeChatPermissionModeLabel,
  nativeChatPermissionPickerTitle
} from '@/components/native-chat/session/options/controls/native-chat-permission-mode-labels'
import { botAgentLabel } from '@/components/bots/bot-presentation'
import { useTranslate } from '@/i18n/use-translate'
import { useRuntimeHostStatusSelector } from '@/store/slices/runtime-status/views/use-runtime-status-view'
import {
  isAgentChatPermissionMode,
  type AgentChatPermissionMode
} from '../../../../../shared/agent-launch/permissions/agent-chat-permission-mode'
import {
  agentChatPermissionModes,
  chatAsksNoApprovals
} from '../../../../../shared/agent-launch/permissions/agent-chat-permission-support'
import { EVENT_ONLY_SCHEDULE } from '../../../../../shared/automation-event-triggers'
import { AUTOMATION_BOT_PERMISSION_MODE_RUNTIME_CAPABILITY } from '../../../../../shared/automations/automation-runtime-capabilities'
import type { AutomationBotTarget } from '../../../../../shared/automations/automation-definition'
import {
  hasProtectedBotPermission,
  isNewBotRunsIn,
  resolveBotAutomationPermission,
  withDefaultBotRunsIn
} from '../../../../../shared/automations/bot-automation-permission'
import { isBotAgent, type Bot } from '../../../../../shared/bot-types'
import { parseExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import { lastVerifiedRuntimeStatus } from '../../../../../shared/remote-runtime/host-status/runtime-host-status'
import { AUTOMATION_EDITOR_SECTION_LABEL_CLASS, Field } from '../automation-page-parts'

const INHERIT_VALUE = 'inherit'

function useBotPermissionHostSupported(hostId: Bot['hostId']): boolean {
  const parsed = parseExecutionHostId(hostId)
  const environmentId = parsed?.kind === 'runtime' ? parsed.environmentId : null
  const remoteSupported = useRuntimeHostStatusSelector(environmentId, (entry) =>
    Boolean(
      lastVerifiedRuntimeStatus(entry)?.capabilities?.includes(
        AUTOMATION_BOT_PERMISSION_MODE_RUNTIME_CAPABILITY
      )
    )
  )
  return environmentId === null ? true : remoteSupported
}

export function AutomationBotPermissionField({
  target,
  bot,
  eventsOnly,
  hasEvents,
  isOnce,
  onChange
}: {
  target: AutomationBotTarget
  bot: Pick<Bot, 'name' | 'agent' | 'launch' | 'hostId' | 'permissionMode'>
  eventsOnly: boolean
  hasEvents: boolean
  isOnce: boolean
  onChange: (target: AutomationBotTarget) => void
}): React.JSX.Element | null {
  const t = useTranslate()
  const hostSupported = useBotPermissionHostSupported(bot.hostId)
  const eligible = !eventsOnly && !hasEvents && !isOnce && isNewBotRunsIn(target.runsIn)
  const hasOverride = hasProtectedBotPermission(target)
  if (!hasOverride && (!eligible || !hostSupported)) {
    return null
  }
  const resolution = resolveBotAutomationPermission(
    {
      dtstart: eventsOnly ? EVENT_ONLY_SCHEDULE.dtstart : 1,
      ...(hasEvents
        ? { on: [{ id: 'event', source: 'slack' as const, event: 'message' as const }] }
        : {}),
      ...(isOnce ? { once: {} } : {}),
      bot: target
    },
    bot
  )
  const effectiveAgent = resolution.agent
  const effectiveAgentLabel = isBotAgent(effectiveAgent)
    ? botAgentLabel(effectiveAgent)
    : effectiveAgent
  const agentSupport = agentChatPermissionModes(effectiveAgent)
  const noApprovals = chatAsksNoApprovals(effectiveAgent)
  const clearOverride = (): void => {
    const rest: AutomationBotTarget = { ...withDefaultBotRunsIn(target) }
    delete rest.permissionMode
    onChange(rest)
  }
  const offeredModes: readonly AgentChatPermissionMode[] = agentSupport
    ? agentSupport.modes
    : ['full-access']
  const downgradedFrom = resolution.kind === 'override' ? resolution.downgradedFrom : null
  const blockedRequestedMode =
    resolution.kind === 'blocked' && resolution.reason === 'no-approval-agent'
      ? (resolution.requestedMode ?? null)
      : null
  const selectedValue =
    resolution.kind === 'inherited'
      ? INHERIT_VALUE
      : resolution.kind === 'override' && downgradedFrom === null
        ? resolution.effectiveMode
        : ''
  const unsupportedIntentLabel = downgradedFrom
    ? nativeChatPermissionModeLabel(downgradedFrom, t)
    : blockedRequestedMode
      ? nativeChatPermissionModeLabel(blockedRequestedMode, t)
      : undefined
  const label = nativeChatPermissionPickerTitle(t)
  const inheritLabel = t('automations.botTarget.permissionInherit', 'Same as {{name}}', {
    name: bot.name
  })
  const botModeLabel = bot.permissionMode
    ? nativeChatPermissionModeLabel(bot.permissionMode, t)
    : null
  const blockedByNoApprovals =
    resolution.kind === 'blocked' &&
    (resolution.reason === 'no-approval-agent' || resolution.reason === 'invalid-no-approval-agent')

  const invalidDisplay =
    resolution.kind === 'invalid'
      ? resolution.displayValue
      : resolution.kind === 'blocked' && resolution.reason === 'invalid-no-approval-agent'
        ? (resolution.displayValue ?? '[invalid]')
        : null
  const clearReason =
    invalidDisplay !== null
      ? t(
          'automations.botTarget.permissionInvalidStored',
          'Unrecognized saved permission override ({{value}}). Runs are restricted until you clear it.',
          { value: invalidDisplay }
        )
      : resolution.kind === 'blocked' && resolution.reason === 'ineligible'
        ? t(
            'automations.botTarget.permissionClearBeforeChange',
            'Clear the permission override before switching to a chat, adding events, or removing the schedule.'
          )
        : null

  return (
    <SecuritySurface>
      <div className="flex flex-col gap-2 rounded-md border border-border bg-card p-3">
        <Field labelClassName={AUTOMATION_EDITOR_SECTION_LABEL_CLASS} label={label}>
          {clearReason ? (
            <div className="flex flex-col gap-2">
              <p className="flex items-start gap-1.5 text-xs text-destructive">
                <AlertTriangle className="mt-0.5 size-3.5 shrink-0" />
                <span>{clearReason}</span>
              </p>
              <Button type="button" variant="outline" size="sm" onClick={clearOverride}>
                {t('automations.botTarget.permissionClearOverride', 'Clear override')}
              </Button>
            </div>
          ) : (
            <Select
              value={selectedValue}
              onValueChange={(next) => {
                if (next === INHERIT_VALUE) {
                  clearOverride()
                } else if (isAgentChatPermissionMode(next)) {
                  onChange({ ...withDefaultBotRunsIn(target), permissionMode: next })
                }
              }}
            >
              <SelectTrigger aria-label={label} className="w-full">
                <SelectValue placeholder={unsupportedIntentLabel} />
              </SelectTrigger>
              <SecuritySurface>
                <SelectContent position="popper" side="bottom" align="start" sideOffset={4}>
                  <SelectItem value={INHERIT_VALUE}>
                    <span>{botModeLabel ? `${inheritLabel} (${botModeLabel})` : inheritLabel}</span>
                  </SelectItem>
                  {offeredModes.map((mode) => {
                    const Icon = NATIVE_CHAT_PERMISSION_MODE_ICONS[mode]
                    return (
                      <SelectItem key={mode} value={mode}>
                        <Icon className="size-3.5 shrink-0" />
                        <span>{nativeChatPermissionModeLabel(mode, t)}</span>
                      </SelectItem>
                    )
                  })}
                </SelectContent>
              </SecuritySurface>
            </Select>
          )}
          {resolution.kind === 'override' && downgradedFrom === null ? (
            <p className="text-xs text-muted-foreground">
              {nativeChatPermissionModeDescription(resolution.effectiveMode, effectiveAgent, t)}
            </p>
          ) : null}
          {resolution.kind === 'override' && downgradedFrom !== null ? (
            <p className="flex items-start gap-1.5 text-xs text-destructive">
              <AlertTriangle className="mt-0.5 size-3.5 shrink-0" />
              <span>
                {t(
                  'automations.botTarget.permissionDowngraded',
                  'Saved override ({{requested}}) is not supported by {{agent}}. Runs use {{effective}} instead.',
                  {
                    requested: nativeChatPermissionModeLabel(downgradedFrom, t),
                    agent: effectiveAgentLabel,
                    effective: nativeChatPermissionModeLabel(resolution.effectiveMode, t)
                  }
                )}
              </span>
            </p>
          ) : null}
          {blockedByNoApprovals ? (
            <p className="flex items-start gap-1.5 text-xs text-destructive">
              <AlertTriangle className="mt-0.5 size-3.5 shrink-0" />
              <span>
                {t(
                  'automations.botTarget.permissionNoApprovalAgentWarning',
                  '{{agent}} asks no approvals, so restrictive overrides will block runs. Clear the override or switch agents.',
                  { agent: effectiveAgentLabel }
                )}
              </span>
            </p>
          ) : noApprovals && eligible ? (
            <p className="text-xs text-muted-foreground">
              {t(
                'automations.botTarget.permissionNoApprovalAgentHint',
                '{{agent}} asks no approvals and runs with every tool it has.',
                { agent: effectiveAgentLabel }
              )}
            </p>
          ) : null}
        </Field>
      </div>
    </SecuritySurface>
  )
}
