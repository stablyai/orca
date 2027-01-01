import { getWorkspaceLineagePolicy } from '#shared/workspace-lineage-policy'
import {
  readAllWorktreeMetaForHost,
  worktreeRowTarget
} from '../../../persistence/host-qualified-worktree-meta'
import { projectConflictAfterCheckout } from './runtime-project-lineage'
import type { FolderWorkspace } from '../../../../shared/folder-workspaces/folder-workspace-types'

import type { Worktree } from '../../../../shared/worktree/types'
import type {
  CrossStoreInferredSource,
  CrossStoreParentRef,
  CrossStoreWorkspaceLineage,
  WorktreeLineage,
  WorktreeLineageWarning,
  WorkspaceLineage
} from '../../../../shared/worktree/lineage-types'
import {
  type WorkspaceKey,
  worktreeWorkspaceKey
} from '../../../../shared/workspace/identity/workspace-scope'
import type { RuntimeStore } from '../../construction/runtime-store-contract'

type LineageParent =
  | {
      type: 'worktree'
      workspaceKey: WorkspaceKey
      worktree: Pick<Worktree, 'id'>
      instanceId: string | null
    }
  | {
      type: 'folder'
      workspaceKey: WorkspaceKey
      folderWorkspace: FolderWorkspace
      instanceId: string | null
    }

export type WorktreeLineageRecordingResolution =
  | {
      kind: 'lineage'
      parent: LineageParent
      origin: WorktreeLineage['origin']
      capture: WorktreeLineage['capture']
      inferredBotHome?: true
      orchestrationRunId?: string
      taskId?: string
      coordinatorHandle?: string
      createdByTerminalHandle?: string
    }
  | CrossStoreLineageResolution
  | { kind: 'none'; warnings: WorktreeLineageWarning[] }

/** A parent in another Orca store; saved only in crossStoreLineageByChildKey. */
export type CrossStoreLineageResolution = {
  kind: 'crossStore'
  parent: CrossStoreParentRef
  origin: WorktreeLineage['origin']
  capture: WorktreeLineage['capture']
}

/** A parent picked in the app (composer or menu), never the CLI's flag. */
export function crossStoreManualLineage(parent: CrossStoreParentRef): CrossStoreLineageResolution {
  return {
    kind: 'crossStore',
    parent,
    origin: 'manual',
    capture: { source: 'manual-action', confidence: 'explicit' }
  }
}

/** App picks are manual; an orchestration-picked parent is orchestration's; else the CLI's flag or inferred caller. */
export function crossStoreCreateLineage(input: {
  crossStoreParent: CrossStoreParentRef
  parentWorkspaceOrigin?: 'manual'
  crossStoreParentInferredFrom?: CrossStoreInferredSource
}): CrossStoreLineageResolution {
  if (
    !input.parentWorkspaceOrigin &&
    input.crossStoreParentInferredFrom === 'active-workspace' &&
    input.crossStoreParent.workspaceKey.startsWith('folder:')
  ) {
    return {
      kind: 'crossStore',
      parent: input.crossStoreParent,
      origin: 'manual',
      capture: { source: 'active-workspace', confidence: 'inferred' }
    }
  }
  if (
    input.parentWorkspaceOrigin === 'manual' ||
    input.crossStoreParentInferredFrom === 'active-workspace'
  ) {
    return crossStoreManualLineage(input.crossStoreParent)
  }
  return {
    kind: 'crossStore',
    parent: input.crossStoreParent,
    origin:
      input.crossStoreParentInferredFrom === 'orchestration-context' ? 'orchestration' : 'cli',
    capture: input.crossStoreParentInferredFrom
      ? { source: input.crossStoreParentInferredFrom, confidence: 'inferred' }
      : { source: 'explicit-cli-flag', confidence: 'explicit' }
  }
}

export function recordCreatedWorktreeLineage(
  store: RuntimeStore | null,
  worktree: Pick<Worktree, 'id' | 'instanceId' | 'hostId'> & { comment?: string },
  resolution: WorktreeLineageRecordingResolution
): {
  lineage: WorktreeLineage | null
  workspaceLineage: WorkspaceLineage | null
  crossStoreLineage?: CrossStoreWorkspaceLineage | null
  warnings: WorktreeLineageWarning[]
} {
  const warnings = resolution.kind === 'none' ? [...resolution.warnings] : []
  let lineage: WorktreeLineage | null = null
  let workspaceLineage: WorkspaceLineage | null | undefined = null
  const target = store ? worktreeRowTarget(store, worktree) : undefined
  const restricted = getWorkspaceLineagePolicy(store?.getSettings?.()) === 'same-project'
  const rootWithDiagnostic = () => {
    if (restricted && store && target && warnings.length) {
      const meta = readAllWorktreeMetaForHost(store, target.hostId)[worktree.id]
      const comment = appendLineageDiagnosticComment(meta?.comment, { kind: 'none', warnings })
      if (comment !== undefined) {
        if (comment !== meta?.comment) {
          store.setWorktreeMeta(target, { comment })
        }
        // Creation returns this snapshot, which predates the diagnostic write.
        worktree.comment = comment
      }
    }
    return { lineage: null, workspaceLineage: null, warnings }
  }
  if (restricted && resolution.kind !== 'none') {
    const conflict = projectConflictAfterCheckout(store, target, worktree, resolution)
    if (conflict) {
      warnings.push(conflict)
      return rootWithDiagnostic()
    }
  }
  if (resolution.kind === 'crossStore') {
    return { lineage, workspaceLineage, ...recordCrossStoreLineage(store, worktree, resolution) }
  }
  if (resolution.kind !== 'lineage') {
    return rootWithDiagnostic()
  }

  const childInstanceId = worktree.instanceId
  const parentInstanceId = resolution.parent.instanceId
  const createdAt = Date.now()
  if (
    resolution.parent.type === 'worktree' &&
    childInstanceId &&
    parentInstanceId &&
    target &&
    store
  ) {
    lineage =
      store.setWorktreeLineage(target, {
        worktreeId: worktree.id,
        worktreeInstanceId: childInstanceId,
        parentWorktreeId: resolution.parent.worktree.id,
        parentWorktreeInstanceId: parentInstanceId,
        origin: resolution.origin,
        capture: resolution.capture,
        ...(resolution.orchestrationRunId
          ? { orchestrationRunId: resolution.orchestrationRunId }
          : {}),
        ...(resolution.taskId ? { taskId: resolution.taskId } : {}),
        ...(resolution.coordinatorHandle
          ? { coordinatorHandle: resolution.coordinatorHandle }
          : {}),
        ...(resolution.createdByTerminalHandle
          ? { createdByTerminalHandle: resolution.createdByTerminalHandle }
          : {}),
        createdAt
      }) ?? null
    if (!lineage) {
      // The id's lineage belongs to a same-id twin on another host; its workspace row too.
      warnings.push({
        code: 'LINEAGE_PARENT_CONTEXT_CONFLICT',
        message:
          'Worktree created, but its lineage is held by a workspace at the same path on another host.'
      })
      return { lineage, workspaceLineage, warnings }
    }
  } else if (resolution.parent.type === 'worktree') {
    warnings.push({
      code: 'LINEAGE_PARENT_CONTEXT_MISSING',
      message:
        'Worktree created, but Orca could not record lineage because instance identity was unavailable.',
      details: {
        childHasInstanceId: Boolean(childInstanceId),
        parentHasInstanceId: Boolean(parentInstanceId),
        storeSupportsLineage: Boolean(store)
      }
    })
  }
  if (!childInstanceId) {
    return { lineage, workspaceLineage, warnings }
  }
  const row: WorkspaceLineage = {
    childWorkspaceKey: worktreeWorkspaceKey(worktree.id),
    childInstanceId,
    parentWorkspaceKey: resolution.parent.workspaceKey,
    parentInstanceId:
      resolution.parent.type === 'folder' ? resolution.parent.folderWorkspace.id : parentInstanceId,
    origin: resolution.origin,
    capture: resolution.capture,
    ...(resolution.taskId ? { taskId: resolution.taskId } : {}),
    ...(resolution.orchestrationRunId ? { orchestrationRunId: resolution.orchestrationRunId } : {}),
    ...(resolution.coordinatorHandle ? { coordinatorHandle: resolution.coordinatorHandle } : {}),
    ...(resolution.createdByTerminalHandle
      ? { createdByTerminalHandle: resolution.createdByTerminalHandle }
      : {}),
    createdAt
  }
  if (resolution.parent.type === 'folder') {
    // Created already: a same-id twin owning the bucket leaves the folder link unsaved, with a warning.
    workspaceLineage = (target && store?.setFolderParentLineage(target, row)) ?? null
    if (!workspaceLineage) {
      warnings.push({
        code: 'LINEAGE_PARENT_CONTEXT_CONFLICT',
        message:
          'Worktree created, but its lineage is held by a workspace at the same path on another host.'
      })
    }
  } else if (lineage) {
    // setWorktreeLineage already wrote this row as the link's workspace projection.
    workspaceLineage = row
  } else if (store) {
    workspaceLineage = store.setWorkspaceLineage(row)
  }
  return { lineage, workspaceLineage: workspaceLineage ?? null, warnings }
}

function recordCrossStoreLineage(
  store: RuntimeStore | null,
  worktree: Pick<Worktree, 'id' | 'instanceId' | 'hostId'>,
  resolution: CrossStoreLineageResolution
): { crossStoreLineage: CrossStoreWorkspaceLineage | null; warnings: WorktreeLineageWarning[] } {
  const target = store ? worktreeRowTarget(store, worktree) : undefined
  const crossStoreLineage =
    worktree.instanceId && target
      ? (store?.setCrossStoreWorkspaceLineage(
          {
            childWorkspaceKey: worktreeWorkspaceKey(worktree.id),
            childInstanceId: worktree.instanceId,
            parent: resolution.parent,
            origin: resolution.origin,
            capture: resolution.capture,
            createdAt: Date.now()
          },
          target.hostId
        ) ?? null)
      : null
  return {
    crossStoreLineage,
    warnings: crossStoreLineage
      ? []
      : [
          {
            code: 'LINEAGE_PARENT_CONTEXT_MISSING',
            message:
              'Worktree created, but Orca could not record its parent on another machine for this workspace.'
          }
        ]
  }
}

export function appendLineageDiagnosticComment(
  comment: string | undefined,
  resolution: { kind: string; warnings?: readonly WorktreeLineageWarning[] }
): string | undefined {
  if (resolution.kind !== 'none' || !resolution.warnings?.length) {
    return comment
  }
  const diagnostics = resolution.warnings
    .map((warning) => {
      const details = warning.details ?? {}
      const references = [
        'parentWorkspaceKey',
        'parentInstallationId',
        'taskId',
        'orchestrationRunId',
        'coordinatorHandle',
        'createdByTerminalHandle'
      ].flatMap((key) => (typeof details[key] === 'string' ? [`${key}=${details[key]}`] : []))
      return `${warning.message}${references.length ? ` (${references.join(', ')})` : ''}`
    })
    .join('\n')
  if (comment?.endsWith(diagnostics)) {
    return comment
  }
  return comment ? `${comment}\n\n${diagnostics}` : diagnostics
}
