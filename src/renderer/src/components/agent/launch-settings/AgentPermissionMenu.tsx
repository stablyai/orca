// @protected-copy scope=file
// What a permission choice does: a language pack must never misstate it.
import { useTranslate } from '../../../i18n/use-translate'
import { cn } from '../../../lib/class-names'
import { ChevronDown } from 'lucide-react'
import { Button } from '../../ui/button'
import { Label } from '../../ui/label'
import { DropdownMenu, DropdownMenuContent, DropdownMenuTrigger } from '../../ui/dropdown-menu'
import { nativeChatPermissionModeLabel } from '../../native-chat/session/options/controls/native-chat-permission-mode-labels'
import type { AgentPickerKeptDefaultPermission } from '../../../../../shared/agent-launch/picker/agent-launch-picker'
import {
  AgentPermissionChoiceName,
  PermissionDefaultBadge,
  useShownPermissionChoice
} from './AgentPermissionChoiceItems'
import { AgentPermissionMenuOptions } from './AgentPermissionMenuOptions'
import type { AgentPermissionChoiceRow } from './agent-permission-choice-row'
import { agentPermissionChoiceLabel } from './agent-permission-choice-label'

export function AgentPermissionMenu({
  agentId,
  label,
  permission,
  defaultPermission,
  onOpenChange,
  disabled,
  size = 'xs',
  layout = 'inline',
  wrap = false,
  showInherited = true,
  rawValue
}: {
  agentId: string
  label: string
  permission: AgentPermissionChoiceRow
  defaultPermission?: AgentPickerKeptDefaultPermission
  onOpenChange?: (open: boolean) => void
  disabled?: boolean
  size?: 'xs' | 'sm'
  /** Row: muted label left and the menu right, like the chat composer's option rows. */
  layout?: 'inline' | 'stacked' | 'row'
  wrap?: boolean
  showInherited?: boolean
  rawValue?: string
}): React.JSX.Element {
  const t = useTranslate()
  const shownChoice = useShownPermissionChoice()
  const terminalChoice = shownChoice(permission.terminalChoice)
  const chatChoice = shownChoice(permission.chatChoice)
  const followAll = t('settings.agents.permissionSameAsAll', 'Same as all agents')
  const ownLabel = agentPermissionChoiceLabel('own', label, t)
  const ownShortLabel = t('settings.agents.permissionOwnShort', 'Own settings')
  const triggerTooltip =
    permission.source === 'all' && defaultPermission?.status === 'ready'
      ? defaultPermission.tooltip
      : undefined
  return (
    <div
      className={cn(
        'flex min-w-0',
        layout === 'stacked'
          ? 'flex-col items-stretch gap-2'
          : layout === 'row'
            ? 'min-h-7 items-center justify-between gap-3'
            : 'flex-wrap items-center gap-x-3 gap-y-1',
        wrap && 'flex-wrap gap-y-1'
      )}
    >
      {layout === 'row' ? (
        <span className="text-xs text-muted-foreground">
          {t('settings.agents.rowPermissions', 'Permissions')}
        </span>
      ) : layout === 'stacked' ? (
        <Label variant="settings">{t('settings.agents.rowPermissions', 'Permissions')}</Label>
      ) : (
        <span className="text-xs font-medium">
          {t('settings.agents.rowPermissions', 'Permissions')}
        </span>
      )}
      <DropdownMenu onOpenChange={onOpenChange}>
        <DropdownMenuTrigger asChild disabled={disabled}>
          <Button
            type="button"
            variant="outline"
            size={size}
            aria-label={t('settings.agents.rowPermissionsLabel', '{{agent}} permissions', {
              agent: label
            })}
            aria-description={triggerTooltip}
            className={cn(
              'min-w-0 max-w-full',
              layout === 'inline' && 'h-auto min-h-6',
              wrap &&
                'h-auto min-h-6 max-w-full shrink-0 text-left whitespace-normal wrap-anywhere',
              layout === 'stacked' && 'w-full justify-between'
            )}
          >
            <span
              className={cn(
                'flex min-w-0 items-center gap-x-1.5 gap-y-1 text-xs',
                layout === 'inline' && 'flex-wrap',
                (layout === 'inline' || wrap) && 'py-0.5'
              )}
            >
              {permission.source === 'all' && defaultPermission ? (
                defaultPermission.status === 'ready' ? (
                  <>
                    <PermissionDefaultBadge
                      label={defaultPermission.badgeLabel}
                      tooltip={defaultPermission.tooltip}
                      size="sm"
                    />
                    <AgentPermissionChoiceName
                      choice={defaultPermission.choice}
                      ownLabel={ownShortLabel}
                      ownIcon="settings"
                      truncate={!wrap}
                    />
                  </>
                ) : (
                  <span className="truncate text-muted-foreground">{defaultPermission.label}</span>
                )
              ) : (
                <>
                  {permission.source === 'all' ? (
                    layout === 'inline' ? (
                      <span className="whitespace-normal text-left text-muted-foreground">
                        {followAll}
                      </span>
                    ) : (
                      <span className="shrink-0">{followAll} ·</span>
                    )
                  ) : null}
                  <AgentPermissionChoiceName
                    choice={rawValue ? 'own' : permission.choice}
                    ownLabel={rawValue ?? ownLabel}
                    truncate={!wrap}
                  />
                </>
              )}
            </span>
            <ChevronDown className="size-3 shrink-0" />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent
          align="start"
          collisionPadding={8}
          className="w-80 max-w-(--radix-dropdown-menu-content-available-width)"
        >
          <AgentPermissionMenuOptions
            agentId={agentId}
            permission={permission}
            defaultPermission={defaultPermission}
            disabled={disabled}
            rawValue={rawValue}
            showInherited={showInherited}
            followAll={followAll}
            ownLabel={ownLabel}
            ownShortLabel={ownShortLabel}
          />
        </DropdownMenuContent>
      </DropdownMenu>
      {terminalChoice === 'own' && chatChoice ? (
        <span className="text-xs text-muted-foreground">
          {t(
            'settings.agents.permissionSurfaceDifference',
            'Terminals use the agent’s own settings; new chats use {{mode}}.',
            { mode: nativeChatPermissionModeLabel(chatChoice, t) }
          )}
        </span>
      ) : !permission.argsSetPermission &&
        terminalChoice &&
        terminalChoice !== 'own' &&
        chatChoice &&
        terminalChoice !== chatChoice ? (
        <span className="text-xs text-muted-foreground">
          {t(
            'settings.agents.permissionModeSurfaceDifference',
            'Terminals use {{terminal}}; new chats use {{mode}}.',
            {
              terminal: nativeChatPermissionModeLabel(terminalChoice, t),
              mode: nativeChatPermissionModeLabel(chatChoice, t)
            }
          )}
        </span>
      ) : null}
    </div>
  )
}
