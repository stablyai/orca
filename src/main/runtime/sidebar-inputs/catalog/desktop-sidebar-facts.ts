import {
  LOCAL_EXECUTION_HOST_ID,
  getRepoExecutionHostId,
  getSettingsFocusedExecutionHostId,
  normalizeExecutionHostOrder,
  toRuntimeExecutionHostId,
  toSshExecutionHostId,
  type ExecutionHostId
} from '../../../../shared/execution-host/execution-host'
import { applyRepoOrder } from '../../../../shared/project-order-file/canonical-project-order'
import { getActiveCanonicalProjectOrder } from '../../../project-order-file/active-canonical-project-order'
import type { DesktopSidebarFacts } from '../../../../shared/sidebar-list/feed-facts/desktop-sidebar-facts'
import type { GlobalSettings } from '../../../../shared/settings/global-settings-types'
import { getHostDisplayLabelOverrides } from '../../../../shared/execution-host/host-setting-overrides'
import type { SshConnectionState, SshTarget } from '../../../../shared/remote-runtime/ssh/ssh-types'
import type { WslHostStatus } from '../../../../shared/remote-runtime/wsl-hosts/wsl-host-types'
import type { PersistedUIState } from '../../../../shared/orca-profiles/persisted-ui-state-types'
import type { WorkspaceSessionState } from '../../../../shared/workspace-session/workspace-session-state-types'
import { folderWorkspaceKey } from '../../../../shared/workspace/identity/workspace-scope'
import { readAllWorktreeMetaForHost } from '../../../persistence/host-qualified-worktree-meta'
import type { RuntimeStore } from '../../construction/runtime-store-contract'
import {
  runtimeVisibleFolderWorkspaces,
  runtimeVisibleRepos
} from '../../workspaces/catalog/runtime-visible-catalog'

export type DesktopSidebarFactSources = {
  store: Pick<
    RuntimeStore,
    | 'getRepos'
    | 'getProjectGroups'
    | 'getProjectGroup'
    | 'getProjectHostSetups'
    | 'getFolderWorkspace'
    | 'getFolderWorkspaces'
    | 'getSshTargets'
    | 'getAllWorktreeMeta'
    | 'getAllWorktreeMetaForHost'
  > & {
    getWorkspaceSession?: (
      hostId: ExecutionHostId
    ) => Pick<WorkspaceSessionState, 'activeWorktreeId' | 'activeWorkspaceExecutionHostId'>
    getUI?: () => Pick<PersistedUIState, 'manualRepoOrder' | 'workspaceHostOrder'>
    getSettings?: () => Pick<
      GlobalSettings,
      'activeRuntimeEnvironmentId' | 'hostSettingOverrides' | 'showPinnedWorktreesInGroups'
    >
  }
  /** The registry's list, which leaves out targets a paired server owns; the window lists the same. */
  sshTargets: readonly Pick<SshTarget, 'id' | 'label'>[]
  sshStateOf: (targetId: string) => Pick<SshConnectionState, 'status'> | undefined
  /** Empty where WSL hosts cannot exist. */
  wslStatuses: readonly Pick<WslHostStatus, 'environmentId' | 'distro' | 'state'>[]
  /** This store's identity (host-descriptor.ts); absent until its file exists. */
  installationId?: string
}

/** Read on demand: every fact already lives in this host's store or connection registries. */
export function readDesktopSidebarFacts(sources: DesktopSidebarFactSources): DesktopSidebarFacts {
  const { store } = sources
  // Global session fields live on the local slice alone (workspace-session-host-field-ownership.ts).
  const session = store.getWorkspaceSession?.(LOCAL_EXECUTION_HOST_ID)
  const ui = store.getUI?.()
  const settings = store.getSettings?.()
  const repos = runtimeVisibleRepos(store)
  const repoHostIds = new Set<ExecutionHostId>(repos.map((repo) => getRepoExecutionHostId(repo)))

  const pinned = new Set<string>()
  for (const hostId of repoHostIds) {
    for (const [worktreeId, meta] of Object.entries(readAllWorktreeMetaForHost(store, hostId))) {
      if (meta.isPinned) {
        pinned.add(worktreeId)
      }
    }
  }
  for (const folder of runtimeVisibleFolderWorkspaces(store)) {
    if (folder.isPinned) {
      pinned.add(folderWorkspaceKey(folder.id))
    }
  }

  return {
    desktopActive: {
      hostId: session?.activeWorkspaceExecutionHostId ?? null,
      worktreeId: session?.activeWorktreeId ?? null
    },
    pinnedWorkspaceIds: [...pinned].sort(),
    repoOrder: applyRepoOrder(repos, ui?.manualRepoOrder, getActiveCanonicalProjectOrder()).map(
      (repo) => ({
        hostId: getRepoExecutionHostId(repo),
        repoId: repo.id
      })
    ),
    workspaceHostOrder: normalizeExecutionHostOrder(ui?.workspaceHostOrder),
    sshHosts: Object.fromEntries(
      sources.sshTargets.map((target) => [
        toSshExecutionHostId(target.id),
        { label: target.label, status: sources.sshStateOf(target.id)?.status ?? null }
      ])
    ),
    wslHosts: Object.fromEntries(
      sources.wslStatuses.map((status) => [
        toRuntimeExecutionHostId(status.environmentId),
        { distro: status.distro, state: status.state }
      ])
    ),
    focusedHostId: getSettingsFocusedExecutionHostId(settings),
    hostLabels: Object.fromEntries(getHostDisplayLabelOverrides(settings)),
    showPinnedInGroups: settings?.showPinnedWorktreesInGroups === true,
    ...(sources.installationId ? { installationId: sources.installationId } : {})
  }
}
