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
import { AUTOMATION_BOT_PERMISSION_MODE_RUNTIME_CAPABILITY } from '../../../../../shared/automations/automation-runtime-capabilities'
import type { AutomationBotTarget } from '../../../../../shared/automations/automation-definition'
import {
  formatUnknownPermissionValue,
  hasProtectedBotPermission
} from '../../../../../shared/automations/bot-automation-permission'
import { botAutomationSetup } from '../../../../../shared/bots/bot-agent-setup'
import type { Bot } from '../../../../../shared/bot-types'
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
  const eligible = !eventsOnly && !hasEvents && !isOnce && target.runsIn === 'new'
  const hasOverride = hasProtectedBotPermission(target)
  if (!hasOverride && (!eligible || !hostSupported)) {
    return null
  }
  const effectiveAgent = botAutomationSetup(target, bot).agent
  const agentSupport = agentChatPermissionModes(effectiveAgent)
  const noApprovals = chatAsksNoApprovals(effectiveAgent)
  const raw: unknown = target.permissionMode
  const validMode = isAgentChatPermissionMode(raw) ? raw : null
  const invalidStored = hasOverride && validMode === null
  const clearOverride = (): void => {
    const rest: AutomationBotTarget = { ...target }
    delete rest.permissionMode
    onChange(rest)
  }
  const offeredModes: readonly AgentChatPermissionMode[] = agentSupport
    ? validMode && !agentSupport.modes.includes(validMode)
      ? [...agentSupport.modes, validMode]
      : agentSupport.modes
    : validMode && validMode !== 'full-access'
      ? [validMode, 'full-access']
      : ['full-access']
  const label = nativeChatPermissionPickerTitle(t)
  const inheritLabel = t('automations.botTarget.permissionInherit', 'Same as {{name}}', {
    name: bot.name
  })
  const botModeLabel = bot.permissionMode
    ? nativeChatPermissionModeLabel(bot.permissionMode, t)
    : null
  const blockedByNoApprovals =
    noApprovals && (invalidStored || (validMode !== null && validMode !== 'full-access'))

  const clearReason = invalidStored
    ? t(
        'automations.botTarget.permissionInvalidStored',
        'Unrecognized saved permission override ({{value}}). Runs are restricted until you clear it.',
        { value: formatUnknownPermissionValue(raw) }
      )
    : !eligible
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
              value={validMode ?? INHERIT_VALUE}
              onValueChange={(next) => {
                if (next === INHERIT_VALUE) {
                  clearOverride()
                } else if (isAgentChatPermissionMode(next)) {
                  onChange({ ...target, permissionMode: next })
                }
              }}
            >
              <SelectTrigger aria-label={label} className="w-full">
                <SelectValue />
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
          {validMode && eligible ? (
            <p className="text-xs text-muted-foreground">
              {nativeChatPermissionModeDescription(validMode, effectiveAgent, t)}
            </p>
          ) : null}
          {blockedByNoApprovals ? (
            <p className="flex items-start gap-1.5 text-xs text-destructive">
              <AlertTriangle className="mt-0.5 size-3.5 shrink-0" />
              <span>
                {t(
                  'automations.botTarget.permissionNoApprovalAgentWarning',
                  '{{agent}} asks no approvals, so restrictive overrides will block runs. Clear the override or switch agents.',
                  { agent: botAgentLabel(effectiveAgent) }
                )}
              </span>
            </p>
          ) : noApprovals && eligible ? (
            <p className="text-xs text-muted-foreground">
              {t(
                'automations.botTarget.permissionNoApprovalAgentHint',
                '{{agent}} asks no approvals and runs with every tool it has.',
                { agent: botAgentLabel(effectiveAgent) }
              )}
            </p>
          ) : null}
        </Field>
      </div>
    </SecuritySurface>
  )
}
