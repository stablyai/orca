import React from 'react'
import { useAppStore } from '@/store'
import { appStoreActions } from '@/store/actions'
import { useAppStoreFields, useAppStoreKey } from '@/store/use-app-store-keys'
import {
  DropdownMenuCheckboxItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger
} from '@/components/ui/dropdown-menu'
import type { WorktreeCardProperty } from '../../../../../../shared/ui-chrome/ui-chrome-types'
import {
  getWorktreeCardDisplayLabel,
  type CardDisplayChoiceId
} from '../../worktree-list/controls/sidebar-workspace-option-items'
import { useTranslate } from '@/i18n/use-translate'
import { selectDrawnWorktreeCardStyle } from '@/store/appearance/worktree-card-style'
import { hasMultipleVisibleProjects } from '../../../../../../shared/project/catalog/hidden-projects'
import { selectWorktreeCardIdentityScope } from '../template/worktree-card-identity-scope'
import {
  ClosedThreadsProperty,
  PlainTerminalsProperty
} from '../../threads/unified/UnifiedSidebarOptionItems'
import { AgentModelProperty } from './worktree-card-option-items'
import { projectNamePlacement } from '../controller/worktree-card-model'

const TRACKERS = ['issue', 'linear-issue', 'jira-issue'] as const satisfies CardDisplayChoiceId[]
const MORE_DETAILS = ['ports', 'host', 'automation', 'cli'] as const satisfies CardDisplayChoiceId[]
const MENU_WIDTH = 'w-max min-w-44 max-w-72'

type CardSetting = 'worktreeCardDetailsRow' | 'worktreeCardProjectBadge' | 'worktreeCardProjectName'

const keepOpen = (event: Event): void => event.preventDefault()

function setCardProperties(ids: readonly WorktreeCardProperty[], on: boolean): void {
  const state = useAppStore.getState()
  const rest = state.worktreeCardProperties.filter((id) => !ids.includes(id))
  state.setWorktreeCardProperties(on ? [...rest, ...ids] : rest)
}

function PropertyRow({
  id,
  label
}: {
  id: CardDisplayChoiceId
  label: (id: CardDisplayChoiceId) => string
}): React.JSX.Element {
  const checked = useAppStoreKey('worktreeCardProperties', (ids) => ids.includes(id))
  return (
    <DropdownMenuCheckboxItem
      checked={checked}
      onCheckedChange={(next) => setCardProperties([id], next === true)}
      onSelect={keepOpen}
    >
      {label(id)}
    </DropdownMenuCheckboxItem>
  )
}

function SettingRow({
  setting,
  children
}: {
  setting: CardSetting
  children: React.ReactNode
}): React.JSX.Element {
  const checked = useAppStoreKey('settings', (settings) => settings?.[setting] !== false)
  return (
    <DropdownMenuCheckboxItem
      checked={checked}
      onCheckedChange={(next) => void appStoreActions.updateSettings({ [setting]: next === true })}
      onSelect={keepOpen}
    >
      {children}
    </DropdownMenuCheckboxItem>
  )
}

function CardChoice({
  label,
  boardAttr,
  value,
  onChange,
  children
}: {
  label: string
  boardAttr: '' | undefined
  value: string
  onChange: (value: string) => void
  children: React.ReactNode
}): React.JSX.Element {
  return (
    <DropdownMenuSub>
      <DropdownMenuSubTrigger inset>{label}</DropdownMenuSubTrigger>
      <DropdownMenuSubContent className={MENU_WIDTH} data-workspace-board-preserve-open={boardAttr}>
        <DropdownMenuRadioGroup value={value} onValueChange={onChange}>
          {children}
        </DropdownMenuRadioGroup>
      </DropdownMenuSubContent>
    </DropdownMenuSub>
  )
}

/** One row over all three trackers; a partial set reads as mixed and a click turns all on. */
function IssuesRow(): React.JSX.Element {
  const t = useTranslate()
  const onCount = useAppStoreKey(
    'worktreeCardProperties',
    (ids) => TRACKERS.filter((id) => ids.includes(id)).length
  )
  return (
    <DropdownMenuCheckboxItem
      checked={onCount === TRACKERS.length ? true : onCount === 0 ? false : 'indeterminate'}
      onCheckedChange={(next) => setCardProperties(TRACKERS, next === true)}
      onSelect={keepOpen}
    >
      {t('sidebar.cardDisplay.issues', 'Issues')}
    </DropdownMenuCheckboxItem>
  )
}

function Section({
  label,
  first = false,
  children
}: {
  label: string
  first?: boolean
  children: React.ReactNode
}): React.JSX.Element {
  return (
    // Why: the label keeps its own 5px top padding, so 3px of margin leaves an 8px gap.
    <div role="group" aria-label={label} className={first ? undefined : 'mt-0.75'}>
      <DropdownMenuLabel inset>{label}</DropdownMenuLabel>
      {children}
    </div>
  )
}

/** "Card display": the experimental card style's rows in Workspace, Links and Agents, rare ones under More. */
export function WorktreeCardDisplayMenuItem({
  icon,
  preserveWorkspaceBoardOpen
}: {
  icon?: React.ReactNode
  preserveWorkspaceBoardOpen: boolean
}): React.JSX.Element {
  const t = useTranslate()
  // Why: v1 (PR focused) draws the PR in its status lane, so a PR/MR row would toggle nothing there.
  const isV1Card = useAppStoreFields(
    ['settings', 'worktreeCardsIntroChoice'],
    (s) => selectDrawnWorktreeCardStyle(s) === 'v1'
  )
  const notGroupedByProject = useAppStoreKey('groupBy', (groupBy) => groupBy !== 'repo')
  const multipleProjects = useAppStoreKey('repos', hasMultipleVisibleProjects)
  // Pinned folders show their group badge beside the title, independent of the details row.
  const hasPinnedFolder = useAppStoreKey('folderWorkspaces', (folders) =>
    folders.some((folder) => folder.isPinned && !folder.isArchived)
  )
  const hideIdleIcon = useAppStoreKey('settings', (s) => s?.worktreeCardHideIdleIcon === true)
  const detailsRow = useAppStoreKey('settings', (s) => s?.worktreeCardDetailsRow !== false)
  const projectName = useAppStoreKey('settings', projectNamePlacement)
  const canShowBadge = hasPinnedFolder || (multipleProjects && (!isV1Card || detailsRow))
  const identityScope = useAppStoreFields(
    ['projectGroups', 'repos', 'folderWorkspaces'],
    selectWorktreeCardIdentityScope
  )
  const label = (id: CardDisplayChoiceId): string => getWorktreeCardDisplayLabel(id, identityScope)
  const boardAttr = preserveWorkspaceBoardOpen ? '' : undefined
  return (
    <DropdownMenuSub>
      <DropdownMenuSubTrigger>
        {icon}
        <span className="flex flex-1 items-center justify-between gap-3">
          {t(
            'auto.components.sidebar.SidebarWorkspaceOptionsMenu.newCardDisplay.title',
            'Card display'
          )}
        </span>
      </DropdownMenuSubTrigger>
      <DropdownMenuSubContent className={MENU_WIDTH} data-workspace-board-preserve-open={boardAttr}>
        <Section label={t('sidebar.cardDisplay.workspace', 'Workspace')} first>
          {isV1Card ? (
            <SettingRow setting="worktreeCardDetailsRow">
              {t('sidebar.cardSlot.detailsRow', 'Details row')}
            </SettingRow>
          ) : null}
          <SettingRow setting="worktreeCardProjectBadge">
            {t('sidebar.cardDisplay.projectIcon', 'Project icon')}
          </SettingRow>
          {isV1Card ? (
            <CardChoice
              label={t('sidebar.cardDisplay.workspaceIcon', 'Workspace icon')}
              boardAttr={boardAttr}
              value={hideIdleIcon ? 'status' : 'always'}
              onChange={(value) =>
                void appStoreActions.updateSettings({
                  worktreeCardHideIdleIcon: value === 'status'
                })
              }
            >
              <DropdownMenuRadioItem value="always" onSelect={keepOpen}>
                {t('sidebar.cardDisplay.always', 'Always')}
              </DropdownMenuRadioItem>
              <DropdownMenuRadioItem value="status" onSelect={keepOpen}>
                {t('sidebar.cardDisplay.statusOnly', 'Only for a status')}
              </DropdownMenuRadioItem>
            </CardChoice>
          ) : null}
          {notGroupedByProject ? (
            <CardChoice
              label={t('sidebar.cardProperties.projectName', 'Project name')}
              boardAttr={boardAttr}
              value={projectName === 'badge' && !canShowBadge ? 'hidden' : projectName}
              onChange={(value) =>
                void appStoreActions.updateSettings({
                  worktreeCardProjectName: value !== 'hidden',
                  worktreeCardProjectNameInTitle: value === 'title'
                })
              }
            >
              {canShowBadge ? (
                <DropdownMenuRadioItem value="badge" onSelect={keepOpen}>
                  {hasPinnedFolder
                    ? t('threads.projectBadge', 'Project badge')
                    : t('sidebar.cardDisplay.belowTitle', 'Below title')}
                </DropdownMenuRadioItem>
              ) : null}
              <DropdownMenuRadioItem value="title" onSelect={keepOpen}>
                {t('sidebar.cardDisplay.projectAndWorkspace', 'Project · workspace')}
              </DropdownMenuRadioItem>
              <DropdownMenuRadioItem value="hidden" onSelect={keepOpen}>
                {t('sidebar.cardDisplay.hidden', 'Hidden')}
              </DropdownMenuRadioItem>
            </CardChoice>
          ) : multipleProjects || hasPinnedFolder ? (
            <SettingRow setting="worktreeCardProjectName">
              {t('sidebar.cardProperties.projectName', 'Project name')}
            </SettingRow>
          ) : null}
          <PropertyRow id="branch" label={label} />
        </Section>
        <Section label={t('sidebar.cardDisplay.links', 'Links')}>
          <IssuesRow />
          {isV1Card ? null : <PropertyRow id="pr" label={label} />}
          <PropertyRow id="comment" label={label} />
        </Section>
        <Section label={t('sidebar.cardDisplay.agents', 'Agents')}>
          <PropertyRow id="inline-agents" label={label} />
          <AgentModelProperty>{t('sidebar.cardDisplay.model', 'Model')}</AgentModelProperty>
          <PlainTerminalsProperty />
          <ClosedThreadsProperty />
        </Section>
        <DropdownMenuSub>
          <DropdownMenuSubTrigger inset className="mt-2">
            {t('sidebar.cardDisplay.more', 'More')}
          </DropdownMenuSubTrigger>
          <DropdownMenuSubContent
            className={MENU_WIDTH}
            data-workspace-board-preserve-open={boardAttr}
          >
            <Section label={t('sidebar.cardDisplay.trackers', 'Trackers')} first>
              {TRACKERS.map((id) => (
                <PropertyRow key={id} id={id} label={label} />
              ))}
            </Section>
            <Section label={t('sidebar.cardDisplay.details', 'Details')}>
              {MORE_DETAILS.map((id) => (
                <PropertyRow key={id} id={id} label={label} />
              ))}
            </Section>
          </DropdownMenuSubContent>
        </DropdownMenuSub>
      </DropdownMenuSubContent>
    </DropdownMenuSub>
  )
}
