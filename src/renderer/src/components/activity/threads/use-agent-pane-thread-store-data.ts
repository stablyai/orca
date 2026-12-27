import {
  SEAM_TAB_MAP_FIELDS,
  SEAM_SCOPED_TAB_RECORD_FIELDS
} from '@/store/workspace-layout/seam-record-fields'
import {
  reportingAgentOrchestration,
  selectVisibleAgentOrchestration
} from '@/runtime/agent-orchestration/visible-agent-orchestration'
import { workspaceOwnerKeys } from '@/lib/workspace/ownership/worktree-runtime-owner-state'
import {
  getStructuredAgentSessionTabs,
  type StructuredTab
} from '@/runtime/native-chat/tab-inventory/structured-agent-session-tabs'
import { useAppStore } from '@/store'
import { appRuntimeStatusSubscriptions } from '@/store/slices/runtime-status/views/runtime-status-owner'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { getIndexedRepoMap } from '@/store/repos/repository-catalog-index'
import { getRuntimeEnvironmentConnectionGeneration } from '@/store/slices/runtime-status/runtime-status-connection-generation'
import { getEnvironmentSshStateGeneration } from '@/store/slices/ssh/runtime-environment-ssh'
import { activityCatalogConfirmsAbsence } from '../events/activity-gone-workspace'
import { getIndexedWorktreeMap } from '@/store/slices/worktrees/listing/worktree-catalog-index'
import type { AppState } from '@/store/types'
import {
  getSettingsFocusedExecutionHostId,
  type ExecutionHostId
} from '../../../../../shared/execution-host/execution-host'
import { advanceActivityTabs, type ActivityTabProjection } from '../events/activity-tab-projection'
import {
  selectDetectedWorktreesByRepo,
  selectFolderWorkspaces,
  selectWorktreesByRepo
} from '@/store/workspaces/catalog/workspace-record-fields'
import type { StructuredChatTabNames } from '@/runtime/native-chat/naming/structured-chat-tab-name'
import type { BuildActivityEventsArgs } from '../events/activity-event-builder'

export type AllAgentPaneThreadsStoreData = Pick<
  AppState,
  | 'agentStatusByPaneKey'
  | 'runtimeAgentOrchestrationByPaneKey'
  | 'migrationUnsupportedByPtyId'
  | 'tabsByWorktree'
  | 'ptyIdsByTabId'
  | 'repos'
  | 'projectGroups'
  | 'worktreesByRepo'
  | 'folderWorkspaces'
  | 'folderWorkspaceCatalogByHost'
  | 'removedRuntimeEnvironmentIds'
  | 'floatingWorkspacePath'
  | 'detectedWorktreesByRepo'
  | 'runtimeEnvironments'
  | 'sshConnectionStates'
  | 'worktreeCatalogAuthorityByRepoHost'
  | 'getKnownWorktreeById'
  | 'acknowledgedAgentsByPaneKey'
  | 'activityClearedAtByPaneKey'
  | 'acknowledgeAgents'
  | 'unacknowledgeAgents'
> & {
  /** Current native-chat originals and terminal tabs with semantic identity reuse. */
  activityTabs: ActivityTabProjection
  catalogConnections: string
  /** Same list while no chat tab changes; the builder indexes it by pane key only when a pane needs it. */
  structuredTabs: readonly StructuredTab[]
  worktreeMap: ReturnType<typeof getIndexedWorktreeMap>
  repoMap: ReturnType<typeof getIndexedRepoMap>
  generatedTitlesEnabled: boolean
}

export type AgentPaneThreadsStoreData = AllAgentPaneThreadsStoreData & {
  /** Focused-host fallback for hostless worktrees, shared by the scope filter and the row actions. */
  defaultHostId: ExecutionHostId
}

/** Focused-host fallback for the scope filter and row actions; the unscoped list never reads it. */
export function useAgentPaneThreadsDefaultHostId(): ExecutionHostId {
  return useAppStoreKey('settings', (settings) => getSettingsFocusedExecutionHostId(settings))
}

// Window-wide so every consumer passes the same tab identities to the shared Activity projection.
// Keep original native tabs for owner-qualified names; preserve terminal projections across focus writes.
let tabProjection: {
  raw: AppState['unifiedTabsByWorktree'] | null
  projected: ActivityTabProjection | null
} = { raw: null, projected: null }

/** Drop the window-wide tab projection once no Activity reader is mounted. */
export function releaseActivityTabProjection(): void {
  tabProjection = { raw: null, projected: null }
}

function selectActivityTabs(raw: AppState['unifiedTabsByWorktree']): ActivityTabProjection {
  if (tabProjection.raw === raw && tabProjection.projected) {
    return tabProjection.projected
  }
  const projected = advanceActivityTabs(raw, tabProjection.raw, tabProjection.projected)
  tabProjection = { raw, projected }
  return projected
}

const activityProjectionKeys: readonly (keyof AppState)[] = [
  'agentStatusEpoch',
  'agentStatusByPaneKey',
  'runtimeAgentOrchestrationByPaneKey',
  'remoteAgentOrchestrationByHost',
  'migrationUnsupportedByPtyId',
  ...SEAM_TAB_MAP_FIELDS,
  SEAM_SCOPED_TAB_RECORD_FIELDS[0],
  'floatingWorkspacePath',
  'sshConnectionStates',
  'worktreeCatalogAuthorityByRepoHost',
  'folderWorkspaceCatalogByHost',
  'removedRuntimeEnvironmentIds',
  'getKnownWorktreeById',
  'acknowledgedAgentsByPaneKey',
  'activityClearedAtByPaneKey',
  'acknowledgeAgents',
  'unacknowledgeAgents',
  ...workspaceOwnerKeys
]

/** The status map reads live, so a build kept through repeated reports still sees current rows. */
function sameStatusContent(
  a: AppState['agentStatusByPaneKey'],
  b: AppState['agentStatusByPaneKey']
): boolean {
  return a === b || (a.sharesOwner(b) && a.contentRevision === b.contentRevision)
}

export function sameActivityProjectionStoreInputs(a: AppState, b: AppState): boolean {
  for (const key of activityProjectionKeys) {
    if (
      a[key] !== b[key] &&
      !(
        key === 'agentStatusByPaneKey' &&
        sameStatusContent(a.agentStatusByPaneKey, b.agentStatusByPaneKey)
      )
    ) {
      return false
    }
  }
  return true
}

type ActivityCatalogs = Pick<AppState, 'worktreeCatalogAuthorityByRepoHost'>
const runtimeIdsByCatalog = new WeakMap<
  AppState['worktreeCatalogAuthorityByRepoHost'],
  Set<string>
>()

// A remote Git listing stops proving absence on reconnect, even while the catalog is unchanged.
export function activityCatalogConnections(state: ActivityCatalogs): string {
  const catalogs = state.worktreeCatalogAuthorityByRepoHost
  let ids = runtimeIdsByCatalog.get(catalogs)
  if (!ids) {
    ids = new Set()
    for (const catalog of Object.values(catalogs)) {
      if (catalog?.runtimeAuthority) {
        ids.add(catalog.runtimeAuthority.environmentId)
      }
    }
    runtimeIdsByCatalog.set(catalogs, ids)
  }
  let key = ''
  for (const id of ids) {
    key += `${getRuntimeEnvironmentConnectionGeneration(id)}:${getEnvironmentSshStateGeneration(id)},`
  }
  return key
}

export function subscribeActivityProjectionStore(
  current: () => AllAgentPaneThreadsStoreData | undefined,
  notify: () => void
): () => void {
  const checkConnections = () => {
    const data = current()
    if (data && data.catalogConnections !== activityCatalogConnections(data)) {
      notify()
    }
  }
  const stops = [
    appRuntimeStatusSubscriptions().subscribeStatuses(checkConnections),
    useAppStore.subscribeKeys(['environmentSshStateEpoch'], checkConnections),
    useAppStore.subscribeKeys(activityProjectionKeys, (next, prev) => {
      if (!sameActivityProjectionStoreInputs(prev, next)) {
        notify()
      }
    })
  ]
  return () => stops.forEach((stop) => stop())
}

/** Store inputs for every Activity thread, before any view scope; compare shallowly. */
export function selectAllAgentPaneThreadStoreData(s: AppState): AllAgentPaneThreadsStoreData {
  return {
    agentStatusByPaneKey: s.agentStatusByPaneKey,
    runtimeAgentOrchestrationByPaneKey: reportingAgentOrchestration(
      selectVisibleAgentOrchestration(s)
    ),
    migrationUnsupportedByPtyId: s.migrationUnsupportedByPtyId,
    tabsByWorktree: s.tabsByWorktree,
    ptyIdsByTabId: s.ptyIdsByTabId,
    activityTabs: selectActivityTabs(s.unifiedTabsByWorktree),
    structuredTabs: getStructuredAgentSessionTabs(s.unifiedTabsByWorktree),
    repos: s.repos,
    // Read by getKnownWorktreeById for folder owners, so a change must rebuild Activity owners.
    projectGroups: s.projectGroups,
    worktreesByRepo: selectWorktreesByRepo(s),
    folderWorkspaces: selectFolderWorkspaces(s),
    folderWorkspaceCatalogByHost: s.folderWorkspaceCatalogByHost,
    removedRuntimeEnvironmentIds: s.removedRuntimeEnvironmentIds,
    floatingWorkspacePath: s.floatingWorkspacePath,
    detectedWorktreesByRepo: selectDetectedWorktreesByRepo(s),
    runtimeEnvironments: s.runtimeEnvironments,
    catalogConnections: activityCatalogConnections(s),
    sshConnectionStates: s.sshConnectionStates,
    worktreeCatalogAuthorityByRepoHost: s.worktreeCatalogAuthorityByRepoHost,
    getKnownWorktreeById: s.getKnownWorktreeById,
    worktreeMap: getIndexedWorktreeMap(selectWorktreesByRepo(s)),
    repoMap: getIndexedRepoMap(s.repos),
    acknowledgedAgentsByPaneKey: s.acknowledgedAgentsByPaneKey,
    activityClearedAtByPaneKey: s.activityClearedAtByPaneKey,
    acknowledgeAgents: s.acknowledgeAgents,
    unacknowledgeAgents: s.unacknowledgeAgents,
    generatedTitlesEnabled: s.settings?.tabAutoGenerateTitle === true
  }
}

export function activityEventsArgsFromStoreData(
  storeData: AllAgentPaneThreadsStoreData,
  chatNames: StructuredChatTabNames,
  now: number
): BuildActivityEventsArgs {
  const unifiedTabsByWorktree = storeData.activityTabs
  return {
    chatNames,
    agentStatusByPaneKey: storeData.agentStatusByPaneKey,
    runtimeAgentOrchestrationByPaneKey: storeData.runtimeAgentOrchestrationByPaneKey,
    migrationUnsupportedByPtyId: storeData.migrationUnsupportedByPtyId,
    tabsByWorktree: storeData.tabsByWorktree,
    ptyIdsByTabId: storeData.ptyIdsByTabId,
    unifiedTabsByWorktree,
    structuredTabs: storeData.structuredTabs,
    worktreeMap: storeData.worktreeMap,
    repoMap: storeData.repoMap,
    repos: storeData.repos,
    resolveWorktree: storeData.getKnownWorktreeById,
    confirmsWorktreeAbsence: (id, hostId) => activityCatalogConfirmsAbsence(storeData, id, hostId),
    resolveWorktreeInputs: [
      storeData.runtimeEnvironments,
      storeData.catalogConnections,
      storeData.sshConnectionStates,
      storeData.worktreeCatalogAuthorityByRepoHost,
      selectWorktreesByRepo(storeData),
      selectFolderWorkspaces(storeData),
      storeData.folderWorkspaceCatalogByHost,
      storeData.removedRuntimeEnvironmentIds,
      storeData.projectGroups,
      storeData.repos,
      selectDetectedWorktreesByRepo(storeData),
      storeData.floatingWorkspacePath
    ],
    acknowledgedAgentsByPaneKey: storeData.acknowledgedAgentsByPaneKey,
    activityClearedAtByPaneKey: storeData.activityClearedAtByPaneKey,
    now
  }
}
