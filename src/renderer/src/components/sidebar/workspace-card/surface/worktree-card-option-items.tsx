import React, { useCallback, useMemo } from 'react'
import { useAppStore } from '@/store'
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
  PROPERTY_OPTIONS,
  getWorktreeCardDisplayOptions
} from '../../worktree-list/controls/sidebar-workspace-option-items'
import { useTranslate } from '@/i18n/use-translate'
import { selectDrawnWorktreeCardStyle } from '@/store/appearance/worktree-card-style'
import { hasMultipleVisibleProjects } from '../../../../../../shared/project/catalog/hidden-projects'
import { selectWorktreeCardIdentityScope } from '../template/worktree-card-identity-scope'

type CardMenuItemProps = {
  preserveWorkspaceBoardOpen: boolean
}

function boardAttr(preserveWorkspaceBoardOpen: boolean): '' | undefined {
  return preserveWorkspaceBoardOpen ? '' : undefined
}

const getAppStoreState = (): ReturnType<typeof useAppStore.getState> => useAppStore.getState()

function useToggleCardProperty(): (property: WorktreeCardProperty, checked: boolean) => void {
  const worktreeCardProperties = useAppStoreKey('worktreeCardProperties')
  return useCallback(
    (property, checked) => {
      const next = checked
        ? [...worktreeCardProperties, property]
        : worktreeCardProperties.filter((candidate) => candidate !== property)
      getAppStoreState().setWorktreeCardProperties(next)
    },
    [worktreeCardProperties]
  )
}

function AgentModelProperty(): React.JSX.Element {
  const t = useTranslate()
  const showAgentModels = useAppStoreKey('showAgentModels', (value) => value === true)
  const persistedUIReady = useAppStoreKey('persistedUIReady')
  return (
    <DropdownMenuCheckboxItem
      checked={showAgentModels}
      disabled={!persistedUIReady}
      onCheckedChange={(checked) => getAppStoreState().setShowAgentModels(checked === true)}
      onSelect={(e) => e.preventDefault()}
    >
      {t('sidebar.cardProperties.agentModel', 'Agent model')}
    </DropdownMenuCheckboxItem>
  )
}

/** "Card display": the experimental card style's property rows. */
export function WorktreeCardDisplayMenuItem({
  preserveWorkspaceBoardOpen
}: CardMenuItemProps): React.JSX.Element {
  const t = useTranslate()
  const worktreeCardProperties = useAppStoreKey('worktreeCardProperties')
  const identityScope = useAppStore(selectWorktreeCardIdentityScope)
  const toggleProperty = useToggleCardProperty()
  const isV1Card = useAppStore((s) => selectDrawnWorktreeCardStyle(s) === 'v1')
  // Why: v1 draws the PR in its status lane, so the PR/MR row would toggle nothing visible there.
  const options = useMemo(
    () =>
      getWorktreeCardDisplayOptions(identityScope).filter((opt) => !isV1Card || opt.id !== 'pr'),
    [identityScope, isV1Card]
  )
  const detailsRow = useAppStoreKey(
    'settings',
    (settings) => settings?.worktreeCardDetailsRow !== false
  )
  const projectBadge = useAppStoreKey(
    'settings',
    (settings) => settings?.worktreeCardProjectBadge !== false
  )
  const projectName = useAppStoreKey(
    'settings',
    (settings) => settings?.worktreeCardProjectName !== false
  )
  const notGroupedByProject = useAppStoreKey('groupBy', (groupBy) => groupBy !== 'repo')
  const multipleProjects = useAppStoreKey('repos', hasMultipleVisibleProjects)
  return (
    <DropdownMenuSub>
      <DropdownMenuSubTrigger>
        <span className="flex flex-1 items-center justify-between gap-3">
          {t(
            'auto.components.sidebar.SidebarWorkspaceOptionsMenu.newCardDisplay.title',
            'Card display'
          )}
        </span>
      </DropdownMenuSubTrigger>
      <DropdownMenuSubContent
        className="w-56"
        data-workspace-board-preserve-open={boardAttr(preserveWorkspaceBoardOpen)}
      >
        {isV1Card ? (
          <>
            <DropdownMenuCheckboxItem
              checked={detailsRow}
              onCheckedChange={(checked) =>
                void getAppStoreState().updateSettings({
                  worktreeCardDetailsRow: checked === true
                })
              }
              onSelect={(e) => e.preventDefault()}
            >
              {t('sidebar.cardSlot.detailsRow', 'Details row')}
            </DropdownMenuCheckboxItem>
            <DropdownMenuSeparator />
          </>
        ) : null}
        {options.map((opt) => (
          <React.Fragment key={opt.id}>
            {opt.id === 'branch' && notGroupedByProject ? (
              <>
                <DropdownMenuCheckboxItem
                  checked={projectBadge}
                  onCheckedChange={(checked) =>
                    void getAppStoreState().updateSettings({
                      worktreeCardProjectBadge: checked === true
                    })
                  }
                  onSelect={(e) => e.preventDefault()}
                >
                  {t('sidebar.cardProperties.projectBadge', 'Project badge')}
                </DropdownMenuCheckboxItem>
                {multipleProjects ? (
                  <DropdownMenuCheckboxItem
                    checked={projectName}
                    onCheckedChange={(checked) =>
                      void getAppStoreState().updateSettings({
                        worktreeCardProjectName: checked === true
                      })
                    }
                    onSelect={(e) => e.preventDefault()}
                  >
                    {t('sidebar.cardProperties.projectName', 'Project name')}
                  </DropdownMenuCheckboxItem>
                ) : null}
              </>
            ) : null}
            <DropdownMenuCheckboxItem
              checked={worktreeCardProperties.includes(opt.id)}
              onCheckedChange={(checked) => toggleProperty(opt.id, checked === true)}
              onSelect={(e) => e.preventDefault()}
            >
              {opt.label}
            </DropdownMenuCheckboxItem>
          </React.Fragment>
        ))}
        <AgentModelProperty />
      </DropdownMenuSubContent>
    </DropdownMenuSub>
  )
}

export function WorktreeCardLayoutMenuItem({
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
        <span className="flex flex-1 items-center justify-between">
          <span>
            {t('auto.components.sidebar.SidebarWorkspaceOptionsMenu.320b675c9a', 'Card layout')}
          </span>
          <span className="text-[11px] font-medium text-muted-foreground">{cardLayoutLabel}</span>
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
            getAppStoreState().setWorktreeCardMode(value === 'compact' ? 'Compact' : 'Default')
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
  preserveWorkspaceBoardOpen
}: CardMenuItemProps): React.JSX.Element {
  const t = useTranslate()
  const worktreeCardProperties = useAppStoreKey('worktreeCardProperties')
  const compact = useAppStoreKey('settings', (settings) => settings?.compactWorktreeCards === true)
  const agentActivityDisplayMode = useAppStoreKey('agentActivityDisplayMode')
  const setAgentActivityDisplayMode = getAppStoreState().setAgentActivityDisplayMode
  const toggleProperty = useToggleCardProperty()
  const value = getWorkspaceCardPropertiesValue(worktreeCardProperties, compact)
  return (
    <DropdownMenuSub>
      <DropdownMenuSubTrigger>
        <span className="flex flex-1 items-center justify-between">
          <span>
            {t('auto.components.sidebar.SidebarWorkspaceOptionsMenu.ba87080fb7', 'Show properties')}
          </span>
          {value === null ? null : (
            <span className="text-[11px] font-medium text-muted-foreground">
              {value === 'hover'
                ? t('auto.components.sidebar.SidebarWorkspaceOptionsMenu.3d4b9c4997', 'Hover')
                : value}
            </span>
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
