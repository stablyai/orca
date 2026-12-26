import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import { useMemo } from 'react'
import {
  LOCAL_EXECUTION_HOST_ID,
  parseExecutionHostId,
  type ExecutionHostId
} from '../../../../src/shared/execution-host/execution-host'
import * as hostVisibility from '../../../../src/shared/workspace-view/workspace-host-visibility'
import type { WorkspaceViewChoice } from '../../../../src/shared/workspace-view/workspace-view-options'
import type { ProjectOrderBy } from '../../../../src/shared/ui-chrome/ui-chrome-types'
import type { Translate } from '../../i18n/mobile-i18n'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import type { WorkspaceSectionRepo } from '../../worktree/repositories/workspace-filter-repos'
import {
  getTranslatedHostContextLabel,
  resolveWorktreeHostId
} from '../../worktree/row-presentation/worktree-host-context-labels'
import { withServerHosts } from '../../worktree/execution-hosts/server-workspaces'
import type { MobileViewState } from '../../worktree/workspace-list/workspace-view-settings'
import type { HostScreenController } from '../use-host-screen-controller'
import type { HostViewSettings } from '../view-settings/use-host-view-settings'
import { groupByChoices } from './workspace-option-controls-copy'

export type WorkspaceOptionHost = { id: string; label: string }

/** What the Computers page lists and writes; a desktop's hosts, or Home's paired computers. */
export type WorkspaceOptionHostFilter = {
  hosts: readonly WorkspaceOptionHost[]
  /** Null shows every host. */
  visible: readonly string[] | null
  checked: (host: WorkspaceOptionHost) => boolean
  /** Undefined: the change would hide every host, so the row is disabled. */
  toggle: (host: WorkspaceOptionHost) => (() => void) | undefined
  toggleAll: () => void
  /** Any host the phone can't run on itself, which is when the Computers row shows. */
  hasRemote: boolean
}

/** What the Workspace options sheet reads and writes, apart from where the view is kept. */
export type WorkspaceOptionsModel = {
  view: MobileViewState
  settings: Pick<
    HostViewSettings,
    | 'clearFilters'
    | 'setAgentActivityDisplayMode'
    | 'setCardLayout'
    | 'setProjectOrderBy'
    | 'toggleCardProperty'
    | 'handleSortChange'
    | 'setFilter'
    | 'toggleRepoFilter'
  >
  groupBy: {
    selected: string
    choices: (t: Translate) => readonly WorkspaceViewChoice<string>[]
    onSelect: (id: string) => void
  }
  hostFilter: WorkspaceOptionHostFilter
  orderHosts: readonly {
    hostId: string
    label: string
    client: RpcClient
    executionHosts?: readonly WorkspaceOptionHost[]
  }[]
  uniqueRepos: readonly WorkspaceSectionRepo[]
  projectOrderBy: ProjectOrderBy
  activeFilterCount: number
  showClearProjectFilter: boolean
  /** Whether rows from other devices may be listed, so their switch shows. */
  mayHaveServerHosts: boolean
  /** Folder workspaces are listed, so the branch property also names their path. */
  hasFolderWorkspaces: boolean
  /** "Saving…" while a desktop hasn't taken a change; null when nothing is pending. */
  pendingLine: string | null
}

function useDesktopOptionHosts(controller: HostScreenController): WorkspaceOptionHost[] {
  const t = useMobileTranslation()
  const { displayWorktrees, state } = controller
  return useMemo(() => {
    const ids = new Set<ExecutionHostId>([LOCAL_EXECUTION_HOST_ID])
    state.repoHostIdByRepoId.forEach((id) => ids.add(id))
    state.serverWorkspaces.hosts.forEach((host) => ids.add(host.hostId))
    displayWorktrees.forEach((row) => ids.add(resolveWorktreeHostId(row, state.repoHostIdByRepoId)))
    const hostLabelById = withServerHosts(
      state.hostLabelById,
      state.serverWorkspaces.hosts,
      (host) => host.label
    )
    return [...ids].map((id) => ({
      id,
      label: getTranslatedHostContextLabel(
        id,
        { hostLabelById, hostPlatform: state.hostPlatform },
        t
      )
    }))
  }, [
    displayWorktrees,
    state.repoHostIdByRepoId,
    state.serverWorkspaces.hosts,
    state.hostLabelById,
    state.hostPlatform,
    t
  ])
}

function pendingViewLine(settings: HostViewSettings, t: Translate): string | null {
  const { pending, stale } = settings.pendingViewChanges
  if (!pending.some((change) => change.kind === 'view')) {
    return null
  }
  return stale
    ? t('hostScreen.workspaceOptionsSheet.stillSaving', 'Still saving…')
    : t('hostScreen.workspaceOptionsSheet.saving', 'Saving…')
}

const asExecutionHosts = (hosts: readonly WorkspaceOptionHost[]) =>
  hosts.flatMap((host) => {
    const id = parseExecutionHostId(host.id)?.id
    return id ? [{ id, label: host.label }] : []
  })

/** A desktop's own list: its view is the desktop's, written back as it changes. */
export function useHostWorkspaceOptionsModel(
  controller: HostScreenController
): WorkspaceOptionsModel {
  const t = useMobileTranslation()
  const { settings, state } = controller
  const hosts = useDesktopOptionHosts(controller)
  const visible = state.view.filters.visibleHostIds
  const executionHosts = asExecutionHosts(hosts)
  const checkedIds = new Set<string>(
    visible ? hostVisibility.getCheckedHostRows(executionHosts, visible).map((host) => host.id) : []
  )
  const write = (next: ExecutionHostId[] | null | undefined) =>
    next === undefined ? undefined : () => settings.setFilter('visibleHostIds', next)
  return {
    view: state.view,
    settings,
    groupBy: {
      selected: state.view.groupBy,
      choices: groupByChoices,
      onSelect: (id) => {
        const choice = groupByChoices(t).find((candidate) => candidate.id === id)
        if (choice) {
          settings.handleGroupChange(choice.id)
        }
      }
    },
    hostFilter: {
      hosts,
      visible,
      checked: (host) => checkedIds.has(host.id),
      toggle: (host) => {
        const row = executionHosts.find((candidate) => candidate.id === host.id)
        return row
          ? write(hostVisibility.toggleVisibleHostRow(executionHosts, visible, row))
          : undefined
      },
      toggleAll: () => write(hostVisibility.toggleAllVisibleHosts(executionHosts, visible))?.(),
      hasRemote: executionHosts.some((host) => parseExecutionHostId(host.id)?.kind !== 'local')
    },
    orderHosts:
      controller.hostId && controller.client && !controller.isReadOnly
        ? [
            {
              hostId: controller.hostId,
              client: controller.client,
              label: state.hostName ?? '',
              executionHosts: hosts.filter((host) => !visible || checkedIds.has(host.id))
            }
          ]
        : [],
    uniqueRepos: controller.sectionsResult.uniqueRepos,
    projectOrderBy: controller.projectOrderBy,
    activeFilterCount: controller.activeFilterCount,
    showClearProjectFilter: controller.showClearProjectFilter,
    // Why the host's say-so: a host that keeps the filter to itself cannot apply the phone's value.
    mayHaveServerHosts:
      state.view.sharesOtherClientFilter === true && state.serverWorkspaces.hosts.length > 0,
    hasFolderWorkspaces: state.worktrees.some((row) => row.workspaceKind === 'folder-workspace'),
    pendingLine: pendingViewLine(settings, t)
  }
}
