import React from 'react'
import { useAppStore } from '@/store'
import { useAppStoreFields, useAppStoreKey } from '@/store/use-app-store-keys'
import {
  DropdownMenuCheckboxItem,
  DropdownMenuLabel,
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
import { AgentModelProperty } from './worktree-card-option-items'

const TRACKERS = ['issue', 'linear-issue', 'jira-issue'] as const satisfies CardDisplayChoiceId[]
const MORE_DETAILS = ['ports', 'host', 'automation', 'cli'] as const satisfies CardDisplayChoiceId[]
const MENU_WIDTH = 'w-max min-w-44 max-w-56'

type CardSetting =
  | 'worktreeCardDetailsRow'
  | 'worktreeCardProjectBadge'
  | 'worktreeCardProjectName'
  | 'compactSidebarDensity'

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
  defaultValue = true,
  children
}: {
  setting: CardSetting
  defaultValue?: boolean
  children: React.ReactNode
}): React.JSX.Element {
  const checked = useAppStoreKey('settings', (settings) =>
    defaultValue ? settings?.[setting] !== false : settings?.[setting] === true
  )
  return (
    <DropdownMenuCheckboxItem
      checked={checked}
      onCheckedChange={(next) =>
        void useAppStore.getState().updateSettings({ [setting]: next === true })
      }
      onSelect={keepOpen}
    >
      {children}
    </DropdownMenuCheckboxItem>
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
  preserveWorkspaceBoardOpen
}: {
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
  const identityScope = useAppStoreFields(
    ['projectGroups', 'repos', 'folderWorkspaces'],
    selectWorktreeCardIdentityScope
  )
  const label = (id: CardDisplayChoiceId): string => getWorktreeCardDisplayLabel(id, identityScope)
  const boardAttr = preserveWorkspaceBoardOpen ? '' : undefined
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
      <DropdownMenuSubContent className={MENU_WIDTH} data-workspace-board-preserve-open={boardAttr}>
        <Section label={t('sidebar.cardDisplay.workspace', 'Workspace')} first>
          <SettingRow setting="compactSidebarDensity" defaultValue={false}>
            {t('sidebar.cardDisplay.compactDensity', 'Compact density')}
          </SettingRow>
          {isV1Card ? (
            <SettingRow setting="worktreeCardDetailsRow">
              {t('sidebar.cardSlot.detailsRow', 'Details row')}
            </SettingRow>
          ) : null}
          {notGroupedByProject ? (
            <SettingRow setting="worktreeCardProjectBadge">
              {t('sidebar.cardDisplay.projectIcon', 'Project icon')}
            </SettingRow>
          ) : null}
          {multipleProjects ? (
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
