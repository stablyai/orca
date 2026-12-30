import type { AgentPermissionMode } from '../../../../../../shared/agent-launch/permissions/tui-agent-permissions'
import { cn } from '@/lib/class-names'
import { translate } from '@/i18n/i18n'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import { Button } from '../../../ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '../../../ui/tooltip'
import { SettingsBadge } from '../../form-controls/SettingsFormControls'
import { AgentPermissionModeMenu } from './AgentPermissionModeMenu'
import { agentPermissionModeLabel } from './agent-permission-mode-label'

export type AgentRowPermission = {
  mode: AgentPermissionMode
  /** Mode the global control implies; a different mode is marked as an exception. */
  expectedMode: AgentPermissionMode | null
  autoAvailable: boolean
  onChange: (mode: Exclude<AgentPermissionMode, 'mixed'>) => void
  /** Replaces custom arguments with the expected preset; absent for environment-only agents. */
  reset?: { mode: Exclude<AgentPermissionMode, 'mixed'>; apply: () => void }
}

export function AgentPermissionExceptionBadge({
  label,
  permission,
  onSelect,
  className
}: {
  label: string
  permission: AgentRowPermission
  onSelect: () => void
  className?: string
}): React.JSX.Element {
  const t = useTranslate()
  const { mode } = permission
  const text = mode === 'mixed' ? customLabel(t) : agentPermissionModeLabel(mode, t)
  const button = (
    <button
      type="button"
      onClick={onSelect}
      aria-label={t('settings.agents.editRowPermissions', '{{agent}} permissions: {{mode}}', {
        agent: label,
        mode: text
      })}
      className={cn(
        'flex rounded-full outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50',
        className
      )}
    >
      <SettingsBadge tone="accent" className="max-w-full">
        <span className="truncate">{text}</span>
      </SettingsBadge>
    </button>
  )
  if (mode !== 'mixed') {
    return button
  }
  return (
    <Tooltip>
      <TooltipTrigger asChild>{button}</TooltipTrigger>
      <TooltipContent>
        {t('settings.agents.customArgsTooltip', 'Uses its own launch arguments.')}
      </TooltipContent>
    </Tooltip>
  )
}

function customLabel(t: Translate = translate): string {
  return t('settings.agents.customArgsBadge', 'Custom')
}

export function AgentRowPermissionControl({
  label,
  permission,
  controlRef
}: {
  label: string
  permission: AgentRowPermission
  controlRef: React.Ref<HTMLDivElement>
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <div ref={controlRef} className="flex flex-wrap items-center gap-x-3 gap-y-1">
      <span className="text-xs font-medium">
        {t('settings.agents.rowPermissions', 'Permissions')}
      </span>
      {permission.mode === 'mixed' ? (
        <span className="flex items-center gap-2 text-xs text-muted-foreground">
          {t('settings.agents.customPermissions', 'Custom arguments')}
          {permission.reset ? (
            <Button type="button" variant="outline" size="xs" onClick={permission.reset.apply}>
              {t('settings.agents.replaceWithPermissionMode', 'Replace with {{mode}}', {
                mode: agentPermissionModeLabel(permission.reset.mode, t)
              })}
            </Button>
          ) : null}
        </span>
      ) : (
        <AgentPermissionModeMenu
          mode={permission.mode}
          onChange={permission.onChange}
          label={t('settings.agents.rowPermissionsLabel', '{{agent}} permissions', {
            agent: label
          })}
          autoAvailable={permission.autoAvailable}
        />
      )}
    </div>
  )
}
