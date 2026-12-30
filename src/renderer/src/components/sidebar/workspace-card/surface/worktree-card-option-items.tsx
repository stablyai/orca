import React, { useCallback } from 'react'
import { appStoreActions } from '@/store/actions'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import {
  DropdownMenuCheckboxItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger
} from '@/components/ui/dropdown-menu'
import type { WorktreeCardProperty } from '../../../../../../shared/ui-chrome/ui-chrome-types'
import { getWorkspaceCardPropertiesValue } from '../../../../../../shared/workspace-view/workspace-view-options'
import {
  AGENT_ACTIVITY_DISPLAY_OPTIONS,
  CARD_LAYOUT_OPTIONS,
  PROPERTY_OPTIONS
} from '../../worktree-list/controls/sidebar-workspace-option-items'
import { useTranslate } from '@/i18n/use-translate'
import { optionRowClass, OptionRowValue } from '../../worktree-list/controls/OptionRowValue'
import {
  ClosedThreadsProperty,
  PlainTerminalsProperty
} from '../../threads/unified/UnifiedSidebarOptionItems'

type CardMenuItemProps = {
  icon?: React.ReactNode
  preserveWorkspaceBoardOpen: boolean
}

function boardAttr(preserveWorkspaceBoardOpen: boolean): '' | undefined {
  return preserveWorkspaceBoardOpen ? '' : undefined
}

function useToggleCardProperty(): (property: WorktreeCardProperty, checked: boolean) => void {
  const worktreeCardProperties = useAppStoreKey('worktreeCardProperties')
  return useCallback(
    (property, checked) => {
      const next = checked
        ? [...worktreeCardProperties, property]
        : worktreeCardProperties.filter((candidate) => candidate !== property)
      appStoreActions.setWorktreeCardProperties(next)
    },
    [worktreeCardProperties]
  )
}

export function AgentModelProperty({
  children
}: {
  children?: React.ReactNode
}): React.JSX.Element {
  const t = useTranslate()
  const showAgentModels = useAppStoreKey('showAgentModels', (value) => value === true)
  const persistedUIReady = useAppStoreKey('persistedUIReady')
  return (
    <DropdownMenuCheckboxItem
      checked={showAgentModels}
      disabled={!persistedUIReady}
      onCheckedChange={(checked) => appStoreActions.setShowAgentModels(checked === true)}
      onSelect={(e) => e.preventDefault()}
    >
      {children ?? t('sidebar.cardProperties.agentModel', 'Agent model')}
    </DropdownMenuCheckboxItem>
  )
}

export function ProjectTintProperty(): React.JSX.Element {
  const t = useTranslate()
  const checked = useAppStoreKey(
    'settings',
    (settings) => settings?.worktreeCardProjectTint === true
  )
  return (
    <DropdownMenuCheckboxItem
      checked={checked}
      onCheckedChange={(next) =>
        void appStoreActions.updateSettings({ worktreeCardProjectTint: next === true })
      }
      onSelect={(e) => e.preventDefault()}
    >
      {t('sidebar.cardDisplay.projectTint', 'Tint cards with project color')}
    </DropdownMenuCheckboxItem>
  )
}

export function WorktreeCardLayoutMenuItem({
  icon,
  preserveWorkspaceBoardOpen
}: CardMenuItemProps): React.JSX.Element {
  const t = useTranslate()
  const compact = useAppStoreKey('settings', (settings) => settings?.compactWorktreeCards === true)
  const cardLayout = compact ? 'compact' : 'detailed'
  const cardLayoutLabel =
    CARD_LAYOUT_OPTIONS.find((opt) => opt.id === cardLayout)?.label ?? 'Detailed'
  return (
    <DropdownMenuSub>
      <DropdownMenuSubTrigger>
        {icon}
        <span className={optionRowClass(icon)}>
          <span>
            {t('auto.components.sidebar.SidebarWorkspaceOptionsMenu.320b675c9a', 'Card layout')}
          </span>
          <OptionRowValue>{cardLayoutLabel}</OptionRowValue>
        </span>
      </DropdownMenuSubTrigger>
      <DropdownMenuSubContent
        className="w-44"
        data-workspace-board-preserve-open={boardAttr(preserveWorkspaceBoardOpen)}
      >
        <DropdownMenuRadioGroup
          value={cardLayout}
          onValueChange={(value) => {
            // Apply layout presets so menu selection stays aligned with card-property defaults.
            appStoreActions.setWorktreeCardMode(value === 'compact' ? 'Compact' : 'Default')
          }}
        >
          {CARD_LAYOUT_OPTIONS.map((opt) => (
            <DropdownMenuRadioItem key={opt.id} value={opt.id} onSelect={(e) => e.preventDefault()}>
              {opt.label}
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
      </DropdownMenuSubContent>
    </DropdownMenuSub>
  )
}

/** "Show properties", with the agent activity layout below the property rows. */
export function WorktreeCardPropertiesMenuItem({
  icon,
  preserveWorkspaceBoardOpen
}: CardMenuItemProps): React.JSX.Element {
  const t = useTranslate()
  const worktreeCardProperties = useAppStoreKey('worktreeCardProperties')
  const compact = useAppStoreKey('settings', (settings) => settings?.compactWorktreeCards === true)
  const agentActivityDisplayMode = useAppStoreKey('agentActivityDisplayMode')
  const setAgentActivityDisplayMode = appStoreActions.setAgentActivityDisplayMode
  const toggleProperty = useToggleCardProperty()
  const value = getWorkspaceCardPropertiesValue(worktreeCardProperties, compact)
  return (
    <DropdownMenuSub>
      <DropdownMenuSubTrigger>
        {icon}
        <span className={optionRowClass(icon)}>
          <span>
            {t('auto.components.sidebar.SidebarWorkspaceOptionsMenu.ba87080fb7', 'Show properties')}
          </span>
          {value === null ? null : (
            <OptionRowValue>
              {value === 'hover'
                ? t('auto.components.sidebar.SidebarWorkspaceOptionsMenu.3d4b9c4997', 'Hover')
                : value}
            </OptionRowValue>
          )}
        </span>
      </DropdownMenuSubTrigger>
      <DropdownMenuSubContent
        className="w-48"
        data-workspace-board-preserve-open={boardAttr(preserveWorkspaceBoardOpen)}
      >
        {PROPERTY_OPTIONS.map((opt) => (
          <DropdownMenuCheckboxItem
            key={opt.id}
            checked={worktreeCardProperties.includes(opt.id)}
            onCheckedChange={(checked) => toggleProperty(opt.id, checked === true)}
            onSelect={(e) => e.preventDefault()}
          >
            {opt.label}
          </DropdownMenuCheckboxItem>
        ))}
        <AgentModelProperty />
        <ProjectTintProperty />
        <PlainTerminalsProperty />
        <ClosedThreadsProperty />
        <DropdownMenuSeparator />
        <DropdownMenuLabel>
          {t(
            'auto.components.sidebar.SidebarWorkspaceOptionsMenu.95c9754653',
            'Agent activity layout'
          )}
        </DropdownMenuLabel>
        <DropdownMenuRadioGroup
          value={agentActivityDisplayMode}
          onValueChange={(value) => {
            const next = AGENT_ACTIVITY_DISPLAY_OPTIONS.find((opt) => opt.id === value)
            if (next) {
              setAgentActivityDisplayMode(next.id)
            }
          }}
        >
          {AGENT_ACTIVITY_DISPLAY_OPTIONS.map((opt) => (
            <DropdownMenuRadioItem key={opt.id} value={opt.id} onSelect={(e) => e.preventDefault()}>
              {opt.label}
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
      </DropdownMenuSubContent>
    </DropdownMenuSub>
  )
}
