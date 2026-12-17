import { useMemo } from 'react'
import { useShallow } from '@/store/shallow'
import { captureWorktreeOperationGenerationSnapshot } from '../../workspace/ownership/worktree-operation-generation'
import { useAppStore } from '@/store/index'
import {
  findFirstIndexedWorktree,
  findIndexedWorktreeOwnerForHost
} from '../../workspace/ownership/worktree-runtime-owner-index'
import { findIndexedRepoOwnerForHost } from '../../workspace/ownership/repo-owner-index'
import {
  selectDetectedWorktreesByRepo,
  selectFolderWorkspaces,
  selectWorktreesByRepo
} from '@/store/workspaces/catalog/workspace-record-fields'
import {
  resolveWorktreeOperationRoute,
  resolveWorktreeOperationRouteForHost,
  type WorktreeOperationRouteState
} from '../../workspace/ownership/worktree-operation-route'
import { openWorkspaceEditorItem } from '@/store/slices/editor/tabs/workspace-editor-item'
import { runtimeTargetForOwnerEnvironment } from '@/runtime/rpc/targets/runtime-client-target'
import { translate } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'
import { GIT_GRAPH_TAB_CAPABILITY } from '../../../../../shared/source-control/runtime/git-graph-capabilities'
import { readCachedRuntimeEnvironmentCapability } from '@/runtime/rpc/compatibility/runtime-compatibility-cache'
import { runtimeEnvironmentSupportsCapability } from '@/runtime/rpc/compatibility/runtime-capability-proof'
import {
  LOCAL_EXECUTION_HOST_ID,
  getSshTargetIdForExecutionHost,
  type ExecutionHostId
} from '../../../../../shared/execution-host/execution-host'
import { getOpenFileExecutionHostId } from '../../workspace/ownership/unified-tab-host-ownership'

type ScopeState = WorktreeOperationRouteState &
  Pick<ReturnType<typeof useAppStore.getState>, 'repos' | 'worktreesByRepo'>

export function gitGraphScopeInputs(state: ReturnType<typeof useAppStore.getState>) {
  return {
    repos: state.repos,
    worktreesByRepo: selectWorktreesByRepo(state),
    detectedWorktreesByRepo: selectDetectedWorktreesByRepo(state),
    folderWorkspaces: selectFolderWorkspaces(state),
    projectGroups: state.projectGroups,
    settings: state.settings,
    runtimeEnvironments: state.runtimeEnvironments,
    runtimeEnvironmentCatalogHydrated: state.runtimeEnvironmentCatalogHydrated,
    removedRuntimeEnvironmentIds: state.removedRuntimeEnvironmentIds,
    restoredRuntimeHostIdByWorkspaceSessionKey: state.restoredRuntimeHostIdByWorkspaceSessionKey,
    activeWorktreeId: state.activeWorktreeId,
    activeWorkspaceExecutionHostId: state.activeWorkspaceExecutionHostId
  }
}

export function useGitGraphScope(worktreeId: string, executionHostId?: ExecutionHostId) {
  const inputs = useAppStore(useShallow(gitGraphScopeInputs))
  return useMemo(
    () => gitGraphScope(worktreeId, inputs, executionHostId),
    [worktreeId, inputs, executionHostId]
  )
}

export function gitGraphScope(
  worktreeId: string,
  state: ScopeState = useAppStore.getState(),
  executionHostId?: ExecutionHostId
) {
  const worktrees = selectWorktreesByRepo(state)
  const route = executionHostId
    ? resolveWorktreeOperationRouteForHost(state, worktreeId, executionHostId)
    : resolveWorktreeOperationRoute(state, worktreeId)
  const worktree = route?.executionHostId
    ? findIndexedWorktreeOwnerForHost(worktrees, worktreeId, route.executionHostId)
    : findFirstIndexedWorktree(worktrees, worktreeId)
  const repo =
    worktree &&
    route?.executionHostId &&
    findIndexedRepoOwnerForHost(state.repos, worktree.repoId, route.executionHostId)
  return worktree && route && repo?.kind !== 'folder'
    ? {
        worktree,
        route,
        connectionId: getSshTargetIdForExecutionHost(route.executionHostId),
        target: runtimeTargetForOwnerEnvironment(route.runtimeEnvironmentId)
      }
    : null
}

export function gitGraphSupport(
  worktreeId: string,
  executionHostId?: ExecutionHostId
): boolean | null {
  const scope = gitGraphScope(worktreeId, useAppStore.getState(), executionHostId)
  if (!scope) {
    return null
  }
  return scope.target.kind === 'local'
    ? true
    : readCachedRuntimeEnvironmentCapability(scope.target.environmentId, GIT_GRAPH_TAB_CAPABILITY)
}

export async function probeGitGraphSupport(
  worktreeId: string,
  executionHostId?: ExecutionHostId
): Promise<boolean | null> {
  const scope = gitGraphScope(worktreeId, useAppStore.getState(), executionHostId)
  if (!scope) {
    return null
  }
  return scope.target.kind === 'local'
    ? true
    : runtimeEnvironmentSupportsCapability(scope.target.environmentId, GIT_GRAPH_TAB_CAPABILITY)
}

export function gitGraphUpdateMessage(
  worktreeId: string,
  t: Translate = translate,
  executionHostId?: ExecutionHostId
): string {
  const scope = gitGraphScope(worktreeId, useAppStore.getState(), executionHostId)
  const state = useAppStore.getState()
  const environmentId =
    scope?.target.kind === 'environment' ? scope.target.environmentId : undefined
  const environment =
    scope?.target.kind === 'environment'
      ? state.runtimeEnvironments?.find((entry) => entry.id === environmentId)
      : undefined
  return t('gitGraph.updateHost', 'Update Orca on {{host}} to open the Git Graph', {
    host: environment?.name ?? scope?.route.executionHostId ?? ''
  })
}

export async function openGitGraph(
  worktreeId: string,
  // Lazy so a split is created only when a new tab actually opens.
  resolveTargetGroupId?: () => string | undefined,
  /** The workspace showing the tab, e.g. a folder workspace whose repo card owns this worktree. */
  placementWorkspaceId: string = worktreeId,
  executionHostId?: ExecutionHostId
): Promise<void> {
  const supported = await probeGitGraphSupport(worktreeId, executionHostId)
  if (!supported) {
    return
  }
  const scope = gitGraphScope(worktreeId, useAppStore.getState(), executionHostId)
  if (!scope) {
    return
  }
  const state = useAppStore.getState()
  const existing = state.unifiedTabsByWorktree?.[worktreeId]?.find(
    (tab) => tab.contentType === 'git-graph'
  )
  const id = existing?.entityId ?? `${worktreeId}::git-graph`
  const existingGraphFile =
    state.openFiles.find((file) => file.id === id) ??
    state.openFiles.find((file) => file.mode === 'git-graph' && file.worktreeId === worktreeId)
  if (existingGraphFile) {
    const existingRoute = existingGraphFile.operationProvenance?.generation.route
    const existingHostId = getOpenFileExecutionHostId(existingGraphFile)
    const existingRuntimeId =
      (
        existingRoute?.runtimeEnvironmentId ??
        existingGraphFile.runtimeEnvironmentId ??
        null
      )?.trim() || null
    const requestedHostId = scope.route.executionHostId ?? LOCAL_EXECUTION_HOST_ID
    const requestedRuntimeId = scope.route.runtimeEnvironmentId?.trim() || null
    // 图谱标签页按 worktreeId 单例复用，主机或 runtime 不一致时不能复用另一主机的图谱。
    if (existingHostId !== requestedHostId || existingRuntimeId !== requestedRuntimeId) {
      return
    }
  }
  const label = translate('gitGraph.title', 'Git Graph')
  if (state.openFiles.some((file) => file.id === id)) {
    const placementHasTab =
      state.unifiedTabsByWorktree?.[placementWorkspaceId]?.some(
        (tab) => tab.contentType === 'git-graph' && tab.entityId === id
      ) ?? false
    const targetGroupId = placementHasTab ? undefined : resolveTargetGroupId?.()
    // Why: the resolver may create the split group, so read state after it runs.
    openWorkspaceEditorItem(
      useAppStore.getState(),
      id,
      placementWorkspaceId,
      label,
      'git-graph',
      undefined,
      targetGroupId
    )
    return
  }
  state.openFile(
    {
      filePath: id,
      relativePath: label,
      worktreeId,
      runtimeEnvironmentId: scope.route.runtimeEnvironmentId,
      language: 'plaintext',
      operationProvenance: {
        generation: captureWorktreeOperationGenerationSnapshot(scope.route),
        ownershipProjection: 'explicit'
      },
      mode: 'git-graph'
    },
    { reopenId: id, preview: false, targetGroupId: resolveTargetGroupId?.(), placementWorkspaceId }
  )
}
