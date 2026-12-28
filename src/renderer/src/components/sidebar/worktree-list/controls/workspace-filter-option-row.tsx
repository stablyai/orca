import type React from 'react'
import {
  CalendarClock,
  Columns3,
  GitBranch,
  GitCommitHorizontal,
  MonitorSmartphone,
  Moon,
  SquareArrowOutUpRight,
  SquareTerminal
} from 'lucide-react'
import { canHidePoppedOut } from '@/lib/workspace/ownership/window-ownership-client'
import { useAppStore } from '@/store'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { appStoreActions } from '@/store/actions'
import type { AppState } from '@/store/types'
import { translate } from '@/i18n/i18n'
import { useTranslate } from '@/i18n/use-translate'
import type { WorkspaceViewOptionKey } from '../../../../../../shared/workspace-view/workspace-view-options'
import { FilterToggleRow } from './FilterToggleRow'
import { setShowSleepingWorkspacesKeepingActiveRow } from './sleeping-workspaces-visibility'

export type WorkspaceFilterOptionKey = Extract<
  WorkspaceViewOptionKey,
  | 'hideSleepingWorkspaces'
  | 'alwaysShowDefaultBranchWorkspace'
  | 'hideDefaultBranchWorkspace'
  | 'hideAutomationGeneratedWorkspaces'
  | 'hideCliCreatedWorkspaces'
  | 'hideWorkspacesFromOtherDevices'
  | 'hideDetachedHeadWorkspaces'
>

type FilterRow = {
  icon: React.ReactNode
  label: () => string
  ariaLabel?: () => string
  indented?: boolean
  checked: (state: AppState) => boolean
  set: (next: boolean) => void
}

const FILTER_ROWS: Record<WorkspaceFilterOptionKey, FilterRow> = {
  hideSleepingWorkspaces: {
    icon: <Moon className="size-3.5" />,
    label: () =>
      translate(
        'auto.components.sidebar.SidebarWorkspaceFilterSection.ed1611b65b',
        'Hide sleeping'
      ),
    checked: (state) => !state.showSleepingWorkspaces,
    set: (hide) => setShowSleepingWorkspacesKeepingActiveRow(!hide)
  },
  alwaysShowDefaultBranchWorkspace: {
    icon: <GitBranch className="size-3.5" />,
    label: () =>
      translate(
        'auto.components.sidebar.SidebarWorkspaceFilterSection.keepDefaultBranch',
        'Except default branch'
      ),
    ariaLabel: () =>
      translate(
        'auto.components.sidebar.SidebarWorkspaceFilterSection.keepDefaultBranchAria',
        'Keep the default branch visible while hiding sleeping workspaces'
      ),
    indented: true,
    checked: (state) => state.alwaysShowDefaultBranchWorkspace,
    set: (next) => useAppStore.getState().setAlwaysShowDefaultBranchWorkspace(next)
  },
  hideDefaultBranchWorkspace: {
    icon: <GitBranch className="size-3.5" />,
    label: () =>
      translate(
        'auto.components.sidebar.SidebarWorkspaceFilterSection.c3fa13dc2e',
        'Hide default branch'
      ),
    checked: (state) => state.hideDefaultBranchWorkspace,
    set: (next) => useAppStore.getState().setHideDefaultBranchWorkspace(next)
  },
  hideAutomationGeneratedWorkspaces: {
    icon: <CalendarClock className="size-3.5" />,
    label: () =>
      translate(
        'auto.components.sidebar.SidebarWorkspaceFilterSection.automationCreated',
        'Hide automation-created'
      ),
    checked: (state) => state.hideAutomationGeneratedWorkspaces,
    set: (next) => useAppStore.getState().setHideAutomationGeneratedWorkspaces(next)
  },
  hideCliCreatedWorkspaces: {
    icon: <SquareTerminal className="size-3.5" />,
    label: () =>
      translate(
        'auto.components.sidebar.SidebarWorkspaceFilterSection.cliCreated',
        'Hide CLI-created'
      ),
    checked: (state) => state.hideCliCreatedWorkspaces,
    set: (next) => useAppStore.getState().setHideCliCreatedWorkspaces(next)
  },
  hideWorkspacesFromOtherDevices: {
    icon: <MonitorSmartphone className="size-3.5" />,
    label: () =>
      translate(
        'auto.components.sidebar.SidebarWorkspaceFilterSection.otherClients',
        'Hide other-client workspaces'
      ),
    ariaLabel: () =>
      translate(
        'auto.components.sidebar.SidebarWorkspaceFilterSection.otherClientsAria',
        'Hide workspaces created from other Orca clients on shared remote servers'
      ),
    checked: (state) => state.hideWorkspacesFromOtherDevices,
    set: (next) => useAppStore.getState().setHideWorkspacesFromOtherDevices(next)
  },
  hideDetachedHeadWorkspaces: {
    icon: <GitCommitHorizontal className="size-3.5" />,
    label: () =>
      translate(
        'auto.components.sidebar.SidebarWorkspaceFilterSection.detachedHead',
        'Hide detached HEAD'
      ),
    checked: (state) => state.hideDetachedHeadWorkspaces,
    set: (next) => useAppStore.getState().setHideDetachedHeadWorkspaces(next)
  }
}

export function WorkspaceFilterOptionRow({
  optionKey
}: {
  optionKey: WorkspaceFilterOptionKey
}): React.JSX.Element {
  const row = FILTER_ROWS[optionKey]
  const checked = useAppStore(row.checked)
  return (
    <FilterToggleRow
      icon={row.icon}
      label={row.label()}
      ariaLabel={row.ariaLabel?.()}
      indented={row.indented}
      checked={checked}
      onChange={row.set}
    />
  )
}

/** Offered only while the sidebar is grouped by status; other groupings have no fixed lanes. */
export function HideEmptyStatusesFilterRow(): React.JSX.Element | null {
  const t = useTranslate()
  const groupBy = useAppStoreKey('groupBy')
  const hide = useAppStoreKey(
    'settings',
    (settings) => settings?.showEmptyWorkspaceStatuses !== true
  )
  if (groupBy !== 'workspace-status') {
    return null
  }
  return (
    <FilterToggleRow
      icon={<Columns3 className="size-3.5" />}
      label={t(
        'auto.components.sidebar.SidebarWorkspaceFilterSection.emptyStatuses',
        'Hide empty statuses'
      )}
      checked={hide}
      onChange={(next) =>
        void appStoreActions.updateSettings({ showEmptyWorkspaceStatuses: !next })
      }
    />
  )
}

/** Main-window-only filter row for workspaces, folder workspaces, and projects owned by another window. */
export function HidePoppedOutWorkspacesFilterRow(): React.JSX.Element | null {
  const t = useTranslate()
  const hide = useAppStoreKey('hidePoppedOutWorkspaces')
  const setHide = appStoreActions.setHidePoppedOutWorkspaces
  if (!canHidePoppedOut()) {
    return null
  }
  return (
    <FilterToggleRow
      icon={<SquareArrowOutUpRight className="size-3.5" />}
      label={t(
        'auto.components.sidebar.SidebarWorkspaceFilterSection.poppedOut',
        'Hide popped-out workspaces'
      )}
      checked={hide}
      onChange={setHide}
    />
  )
}
