import type { AgentPickerKeptDefaultPermission } from '../../../../../shared/agent-launch/picker/agent-launch-picker'
import type { AgentPermissionChoiceRow } from './agent-permission-choice-row'
import {
  AgentPermissionChoiceItems,
  AgentPermissionChoiceName,
  PermissionDefaultBadge,
  useShownPermissionChoice
} from './AgentPermissionChoiceItems'
import {
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator
} from '../../ui/dropdown-menu'

export function AgentPermissionMenuOptions({
  agentId,
  permission,
  defaultPermission,
  disabled,
  rawValue,
  showInherited,
  followAll,
  ownLabel,
  ownShortLabel
}: {
  agentId: string
  permission: AgentPermissionChoiceRow
  defaultPermission?: AgentPickerKeptDefaultPermission
  disabled?: boolean
  rawValue?: string
  showInherited: boolean
  followAll: string
  ownLabel: string
  ownShortLabel?: string
}) {
  const shownChoice = useShownPermissionChoice()
  return (
    <DropdownMenuRadioGroup
      value={
        rawValue
          ? `raw:${rawValue}`
          : permission.source === 'all'
            ? 'default'
            : shownChoice(permission.choice)
      }
    >
      {showInherited ? (
        <>
          <DropdownMenuRadioItem
            value="default"
            disabled={disabled}
            aria-description={
              defaultPermission?.status === 'ready' ? defaultPermission.tooltip : undefined
            }
            onSelect={() => permission.onSelect('default')}
          >
            {defaultPermission ? (
              <span className="flex min-w-0 flex-1 items-center justify-between gap-2 py-0.5">
                {defaultPermission.status === 'ready' ? (
                  <>
                    <AgentPermissionChoiceName
                      choice={defaultPermission.choice}
                      ownLabel={ownShortLabel ?? ownLabel}
                      ownIcon="settings"
                      truncate
                    />
                    <PermissionDefaultBadge
                      label={defaultPermission.badgeLabel}
                      tooltip={defaultPermission.tooltip}
                      size="sm"
                    />
                  </>
                ) : (
                  <>
                    <span className="truncate text-muted-foreground">
                      {defaultPermission.label}
                    </span>
                    <PermissionDefaultBadge label={defaultPermission.badgeLabel} size="sm" />
                  </>
                )}
              </span>
            ) : (
              <span className="flex min-w-0 items-center gap-1.5 py-0.5">
                <span className="shrink-0">{followAll} ·</span>
                <AgentPermissionChoiceName
                  choice={permission.defaultChoice}
                  ownLabel={ownLabel}
                  truncate
                />
              </span>
            )}
          </DropdownMenuRadioItem>
          <DropdownMenuSeparator />
        </>
      ) : null}
      {rawValue ? (
        <DropdownMenuRadioItem value={`raw:${rawValue}`}>
          <AgentPermissionChoiceName choice="own" ownLabel={rawValue} truncate />
        </DropdownMenuRadioItem>
      ) : null}
      <AgentPermissionChoiceItems
        choices={permission.choices}
        agent={agentId}
        ownLabel={ownLabel}
        chatOwnSupported={permission.chatOwnSupported === true}
        disabled={disabled}
        onSelect={permission.onSelect}
      />
    </DropdownMenuRadioGroup>
  )
}
