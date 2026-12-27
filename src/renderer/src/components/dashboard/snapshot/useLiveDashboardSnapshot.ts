import { useMemo, useRef } from 'react'
import { useRuntimeStatusByEnvironmentId } from '@/store/slices/runtime-status/views/use-runtime-status-view'
import { selectFolderAncestorsByIdentity } from '@/store/slices/worktrees/metadata/folder-ancestors-by-identity'
import { useBots, useBotsEnabled } from '@/lib/bot-catalog'
import { useAppStore } from '@/store/index'
import {
  useAppStoreFieldsWhen,
  useAppStoreKey,
  useAppStoreKeyWhen
} from '@/store/use-app-store-keys'
import { recomputeOn } from '@/lib/recompute-on'
import { readLiveRuntimePaneTitlesRecord } from '@/store/keyed-subscriptions/live-tab-title-store'
import { useStructuredChatTabNames } from '@/runtime/native-chat/naming/structured-chat-name-observation'
import type { DashboardSnapshot } from '../../../../../shared/agent-status/presentation/dashboard-snapshot'
import { buildDashboardSnapshot } from './build-dashboard-snapshot'
import { createDashboardSnapshotReuse } from './dashboard-snapshot-reuse'
import { useDashboardBotLineage } from './dashboard-bot-lineage'
import { useShownTitlesVersion } from './use-shown-titles-version'
import {
  selectDetectedWorktreesByRepo,
  selectFolderWorkspaces,
  selectWorktreesByRepo
} from '@/store/workspaces/catalog/workspace-record-fields'

/** Build in-window snapshots from the store; pop-out windows instead receive the bridge’s serialized version of the same builder. */
export function useLiveDashboardSnapshot(): DashboardSnapshot {
  const botCatalog = useBots(useBotsEnabled())
  const botLineage = useDashboardBotLineage(botCatalog)
  const runtimeStatusByEnvironmentId = useRuntimeStatusByEnvironmentId()
  const botFolderAncestors = useAppStoreFieldsWhen(
    botCatalog.length > 0,
    [
      'worktreesByRepo',
      'worktreeLineageById',
      'pendingSidebarParents',
      'crossStoreLineageByStoreKey',
      'ownLineageInstallationId',
      'removedRuntimeEnvironmentIds',
      'workspaceLineageByChildKey',
      'folderWorkspaces'
    ],
    (state) => selectFolderAncestorsByIdentity(state, runtimeStatusByEnvironmentId),
    undefined
  )
  const workspaceLineageByChildKey = useAppStoreKeyWhen(
    botCatalog.length > 0,
    'workspaceLineageByChildKey',
    (lineage) => lineage,
    undefined
  )
  const repos = useAppStoreKey('repos')
  const worktreesByRepo = useAppStore((s) => selectWorktreesByRepo(s))
  const tabsByWorktree = useAppStoreKey('tabsByWorktree')
  const unifiedTabsByWorktree = useAppStoreKey('unifiedTabsByWorktree')
  const statusProjection = useAppStoreKey(
    'agentStatusByPaneKey',
    (agentStatusByPaneKey) => agentStatusByPaneKey.projection
  )
  const statusCursor = useAppStoreKey('agentStatusByPaneKey', (agentStatusByPaneKey) =>
    agentStatusByPaneKey.projection.changeCursor()
  )
  const migrationUnsupportedByPtyId = useAppStoreKey('migrationUnsupportedByPtyId')
  const runtimeAgentOrchestrationByPaneKey = useAppStoreKey('runtimeAgentOrchestrationByPaneKey')
  const remoteAgentOrchestrationByHost = useAppStoreKey('remoteAgentOrchestrationByHost')
  const terminalLayoutsByTabId = useAppStoreKey('terminalLayoutsByTabId')
  const ptyIdsByTabId = useAppStoreKey('ptyIdsByTabId')
  const reuse = useRef<ReturnType<typeof createDashboardSnapshotReuse>>(undefined!)
  reuse.current ??= createDashboardSnapshotReuse()
  const liveTitlesVersion = useShownTitlesVersion(reuse.current)
  const baselineRuntimePaneTitlesByTabId = useAppStoreKey('runtimePaneTitlesByTabId')
  const runtimePaneTitlesByTabId = useMemo(
    () =>
      recomputeOn([liveTitlesVersion], () =>
        readLiveRuntimePaneTitlesRecord(baselineRuntimePaneTitlesByTabId)
      ),
    [baselineRuntimePaneTitlesByTabId, liveTitlesVersion]
  )
  const acknowledgedAgentsByPaneKey = useAppStoreKey('acknowledgedAgentsByPaneKey')
  const hostedReviewCache = useAppStoreKey('hostedReviewCache')
  const prCache = useAppStoreKey('prCache')
  // Why: controls idle visibility and gates generated conversation names.
  const settings = useAppStoreKey('settings')
  const workspaceStatuses = useAppStoreKey('workspaceStatuses')
  // Watch every host-profile input like the pop-out bridge; an idle board has no later status event to repair stale byte routing.
  const detectedWorktreesByRepo = useAppStore((s) => selectDetectedWorktreesByRepo(s))
  // Folder workspace host resolution uses these slices instead of git-worktree rows.
  const folderWorkspaces = useAppStore((s) => selectFolderWorkspaces(s))
  const projectGroups = useAppStoreKey('projectGroups')
  const sshTargetLabels = useAppStoreKey('sshTargetLabels')
  const sshConnectionStates = useAppStoreKey('sshConnectionStates')
  const sshStateByEnvironment = useAppStoreKey('sshStateByEnvironment')
  const restoredRuntimeHostIdByWorkspaceSessionKey = useAppStoreKey(
    'restoredRuntimeHostIdByWorkspaceSessionKey'
  )
  const runtimeEnvironments = useAppStoreKey('runtimeEnvironments')
  const runtimeEnvironmentCatalogHydrated = useAppStoreKey('runtimeEnvironmentCatalogHydrated')
  const removedRuntimeEnvironmentIds = useAppStoreKey('removedRuntimeEnvironmentIds')
  const paneForegroundAgentByPaneKey = useAppStoreKey('paneForegroundAgentByPaneKey')
  // Freshness can change buckets without map writes; the epoch invalidates stale-decay memos.
  const agentStatusEpoch = useAppStoreKey('agentStatusEpoch')
  const chatNames = useStructuredChatTabNames()
  const activeWorktreeId = useAppStoreKey('activeWorktreeId')
  const activeWorkspaceExecutionHostId = useAppStoreKey('activeWorkspaceExecutionHostId')

  return useMemo(
    // Read the clock when the freshness epoch invalidates this memo, matching row derivation.
    () =>
      buildDashboardSnapshot(
        {
          chatNames,
          botCatalog,
          botFolderAncestors,
          botLineage,
          workspaceLineageByChildKey,
          activeWorktreeId,
          activeWorkspaceExecutionHostId,
          repos,
          worktreesByRepo,
          tabsByWorktree,
          unifiedTabsByWorktree,
          agentStatusByPaneKey: useAppStore.getState().agentStatusByPaneKey,
          migrationUnsupportedByPtyId,
          runtimeAgentOrchestrationByPaneKey,
          remoteAgentOrchestrationByHost,
          terminalLayoutsByTabId,
          ptyIdsByTabId,
          runtimePaneTitlesByTabId,
          acknowledgedAgentsByPaneKey,
          hostedReviewCache,
          prCache,
          settings,
          workspaceStatuses,
          detectedWorktreesByRepo,
          folderWorkspaces,
          projectGroups,
          sshTargetLabels,
          sshConnectionStates,
          sshStateByEnvironment,
          runtimeStatusByEnvironmentId,
          restoredRuntimeHostIdByWorkspaceSessionKey,
          runtimeEnvironments,
          runtimeEnvironmentCatalogHydrated,
          removedRuntimeEnvironmentIds,
          paneForegroundAgentByPaneKey,
          // Read launch identity non-reactively because Shift+Enter routing does not depend on it; match the bridge gate.
          agentLaunchConfigByPaneKey: useAppStore.getState().agentLaunchConfigByPaneKey
        },
        // oxlint-disable-next-line react/purity -- dashboard snapshot intentionally captures wall time on recompute.
        Date.now(),
        { reuse: reuse.current }
      ),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [
      botCatalog,
      botFolderAncestors,
      botLineage,
      workspaceLineageByChildKey,
      repos,
      worktreesByRepo,
      tabsByWorktree,
      unifiedTabsByWorktree,
      statusProjection,
      statusCursor,
      migrationUnsupportedByPtyId,
      runtimeAgentOrchestrationByPaneKey,
      remoteAgentOrchestrationByHost,
      terminalLayoutsByTabId,
      ptyIdsByTabId,
      runtimePaneTitlesByTabId,
      acknowledgedAgentsByPaneKey,
      hostedReviewCache,
      prCache,
      settings,
      workspaceStatuses,
      detectedWorktreesByRepo,
      folderWorkspaces,
      projectGroups,
      sshTargetLabels,
      sshConnectionStates,
      sshStateByEnvironment,
      runtimeStatusByEnvironmentId,
      restoredRuntimeHostIdByWorkspaceSessionKey,
      runtimeEnvironments,
      runtimeEnvironmentCatalogHydrated,
      removedRuntimeEnvironmentIds,
      paneForegroundAgentByPaneKey,
      chatNames,
      activeWorktreeId,
      activeWorkspaceExecutionHostId,
      agentStatusEpoch,
      // The builder reads each tab's live title itself, so a tab-only retitle changes no other input.
      liveTitlesVersion
    ]
  )
}
