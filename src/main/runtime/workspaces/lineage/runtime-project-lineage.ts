import type { WorktreeLineageRecordingResolution } from './runtime-worktree-lineage-recording'
import type { HostWorktreeTarget } from '../../../../shared/worktree/host-qualified-identity'
import type { WorktreeLineageWarning } from '../../../../shared/worktree/lineage-types'
import type { Worktree } from '../../../../shared/worktree/types'
import { splitWorktreeId } from '../../../../shared/worktree/id'
import { readAllWorktreeMetaForHost } from '../../../persistence/host-qualified-worktree-meta'
import {
  confirmedFolderProject,
  confirmedWorktreeLineageProject,
  getWorkspaceLineagePolicy,
  PROJECT_LINEAGE_CONFLICT_MESSAGE
} from '../../../../shared/workspace-lineage-policy'
import type { RuntimeStore } from '../../construction/runtime-store-contract'
import type { ResolvedWorktree } from '../catalog/runtime-worktree-path-identity'
import type { ExecutionHostId } from '../../../../shared/execution-host/execution-host'
import { worktreeWorkspaceKey } from '../../../../shared/workspace/identity/workspace-scope'
import type {
  WorktreeLineageResolution,
  WorktreeLineageInput
} from './runtime-worktree-lineage-resolution'
import { RuntimeLineageError } from './runtime-lineage-error'
import { validateSavedLineageParentCycle } from './saved-lineage-reads'

export function admitProject(
  store: RuntimeStore | null,
  retained: WorktreeLineageResolution,
  input: WorktreeLineageInput | undefined,
  childHostId?: ExecutionHostId,
  childProjectId?: string,
  inferredPlacement = false
): WorktreeLineageResolution {
  const restricted =
    childHostId && getWorkspaceLineagePolicy(store?.getSettings?.()) === 'same-project'
  if (restricted && retained.kind !== 'none') {
    const parentProjectId =
      retained.kind === 'lineage' && retained.parent.type === 'worktree'
        ? confirmedWorktreeLineageProject(
            {
              projects: store?.getProjects?.() ?? [],
              projectHostSetups: store?.getProjectHostSetups?.() ?? []
            },
            retained.parent.worktree
          )
        : retained.kind === 'lineage' && retained.parent.type === 'folder'
          ? confirmedFolderProject(store?.getProjects?.() ?? [], retained.parent.folderWorkspace)
          : undefined
    if (!childProjectId || !parentProjectId || childProjectId !== parentProjectId) {
      const { parent, ...provenance } = retained
      if (retained.capture.confidence === 'explicit' && !inferredPlacement) {
        throw new RuntimeLineageError(
          'LINEAGE_PARENT_CONTEXT_CONFLICT',
          PROJECT_LINEAGE_CONFLICT_MESSAGE
        )
      }
      return {
        kind: 'none',
        orchestrationProvenance: retained.orchestrationProvenance,
        warnings: [
          {
            code: 'LINEAGE_PARENT_CONTEXT_CONFLICT',
            message: `Workspace created as a root. ${PROJECT_LINEAGE_CONFLICT_MESSAGE}`,
            details: {
              ...input?.orchestrationContext,
              createdByTerminalHandle: input?.callerTerminalHandle,
              ...provenance,
              parentWorkspaceKey: parent.workspaceKey,
              ...(retained.kind === 'crossStore'
                ? { parentInstallationId: retained.parent.installationId }
                : {})
            }
          }
        ]
      }
    }
  }
  return retained
}

export function validateProjectParent(
  store: RuntimeStore | null,
  child: ResolvedWorktree,
  parent: ResolvedWorktree
) {
  if (getWorkspaceLineagePolicy(store?.getSettings?.()) === 'same-project') {
    const catalog = {
      projects: store?.getProjects?.() ?? [],
      projectHostSetups: store?.getProjectHostSetups?.() ?? []
    }
    const childProject = confirmedWorktreeLineageProject(catalog, child)
    if (!childProject || childProject !== confirmedWorktreeLineageProject(catalog, parent)) {
      throw new RuntimeLineageError(
        'LINEAGE_PARENT_CONTEXT_CONFLICT',
        PROJECT_LINEAGE_CONFLICT_MESSAGE
      )
    }
    if (store?.parts?.metadata?.validatePersistedLineageParent && child.hostId) {
      store.parts.metadata.validatePersistedLineageParent(
        {
          childWorkspaceKey: worktreeWorkspaceKey(child.id),
          childInstanceId: child.instanceId,
          parentWorkspaceKey: worktreeWorkspaceKey(parent.id),
          parentInstanceId: parent.instanceId,
          origin: 'manual',
          capture: { source: 'manual-action', confidence: 'explicit' },
          createdAt: Date.now()
        },
        child.hostId
      )
      return
    }
  }
  validateSavedLineageParentCycle(store, child, parent)
}

export function validateLineageUpdate(
  store: RuntimeStore,
  metaUpdates: object,
  crossStore: boolean
) {
  const restricted = getWorkspaceLineagePolicy(store.getSettings()) === 'same-project'
  if (
    restricted &&
    ['projectId', 'hostId', 'projectHostSetupId', 'instanceId', 'identity'].some((key) =>
      Object.hasOwn(metaUpdates, key)
    )
  ) {
    throw new RuntimeLineageError(
      'LINEAGE_PARENT_CONTEXT_CONFLICT',
      'Workspace ownership is assigned by the host project setup, not metadata updates.'
    )
  }
  if (restricted && crossStore) {
    throw new RuntimeLineageError(
      'LINEAGE_PARENT_CONTEXT_CONFLICT',
      PROJECT_LINEAGE_CONFLICT_MESSAGE
    )
  }
  return restricted
}
/** Match update/hydrate/projection host boundaries (#12757): reject explicit cross-host parents before create, warn/drop inferred ones; unknown hosts stay permissive. */
export function enforceCreateLineageHostBoundary(
  resolution: WorktreeLineageResolution,
  childHostId: ExecutionHostId | undefined
): WorktreeLineageResolution {
  if (resolution.kind !== 'lineage' || resolution.parent.type !== 'worktree') {
    return resolution
  }
  const parentHostId = resolution.parent.worktree.hostId
  if (!childHostId || !parentHostId || parentHostId === childHostId) {
    return resolution
  }
  const message = 'Parent worktree must be on the same execution host as the new worktree.'
  if (resolution.capture.confidence === 'explicit') {
    throw new RuntimeLineageError('LINEAGE_PARENT_CONTEXT_CONFLICT', message, {
      nextSteps: ['Pass a parent on the same execution host, or retry with --no-parent.']
    })
  }
  return {
    kind: 'none',
    warnings: [
      {
        code: 'LINEAGE_PARENT_CONTEXT_CONFLICT',
        message: `Worktree created without lineage. ${message}`,
        details: { parentWorktreeId: resolution.parent.worktree.id, parentHostId, childHostId }
      }
    ]
  }
}

// A folder, checkout instance or project may have changed while Git was running.
export function projectConflictAfterCheckout(
  store: RuntimeStore | null,
  target: HostWorktreeTarget | undefined,
  worktree: Pick<Worktree, 'id' | 'instanceId'>,
  resolution: Exclude<WorktreeLineageRecordingResolution, { kind: 'none' }>
): WorktreeLineageWarning | undefined {
  const rows = store && target ? readAllWorktreeMetaForHost(store, target.hostId) : {}
  const catalog = {
    projects: store?.getProjects?.() ?? [],
    projectHostSetups: store?.getProjectHostSetups?.() ?? []
  }
  const childMeta = rows[worktree.id]
  const parent =
    resolution.kind === 'lineage' && resolution.parent.type === 'worktree'
      ? resolution.parent
      : undefined
  const parentMeta = parent ? rows[parent.worktree.id] : undefined
  const childProject = childMeta
    ? confirmedWorktreeLineageProject(catalog, {
        ...childMeta,
        repoId: splitWorktreeId(worktree.id)?.repoId ?? ''
      })
    : undefined
  const folderId =
    resolution.kind === 'lineage' && resolution.parent.type === 'folder'
      ? resolution.parent.folderWorkspace.id
      : undefined
  const folders = folderId
    ? store?.getFolderWorkspaces?.().filter((folder) => folder.id === folderId)
    : undefined
  const parentProject =
    parent && parentMeta
      ? confirmedWorktreeLineageProject(catalog, {
          ...parentMeta,
          repoId: splitWorktreeId(parent.worktree.id)?.repoId ?? ''
        })
      : folders?.length === 1
        ? confirmedFolderProject(catalog.projects, folders[0])
        : undefined
  if (
    !childProject ||
    childProject !== parentProject ||
    childMeta?.instanceId !== worktree.instanceId ||
    parentMeta?.instanceId !== parent?.instanceId
  ) {
    return {
      code: 'LINEAGE_PARENT_CONTEXT_CONFLICT',
      message: `Workspace kept as a root. ${PROJECT_LINEAGE_CONFLICT_MESSAGE}`,
      details: {
        parentWorkspaceKey: resolution.parent.workspaceKey,
        ...(resolution.kind === 'lineage'
          ? {
              taskId: resolution.taskId,
              orchestrationRunId: resolution.orchestrationRunId,
              coordinatorHandle: resolution.coordinatorHandle,
              createdByTerminalHandle: resolution.createdByTerminalHandle
            }
          : { parentInstallationId: resolution.parent.installationId })
      }
    }
  }
  return undefined
}
