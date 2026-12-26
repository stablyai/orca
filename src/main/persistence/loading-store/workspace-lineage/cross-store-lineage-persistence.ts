import {
  getWorkspaceLineagePolicy,
  PROJECT_LINEAGE_CONFLICT_MESSAGE,
  WorkspaceLineagePolicyError
} from '../../../../shared/workspace-lineage-policy'
import type { ExecutionHostId } from '../../../../shared/execution-host/execution-host'
import { WORKSPACE_LINEAGE_DOMAINS } from '../../profile-save-domains'
import type { WorkspaceKey } from '../../../../shared/workspace/identity/workspace-scope'
import type { CrossStoreWorkspaceLineage } from '../../../../shared/worktree/lineage-types'
import { hostWorktreeTarget } from '../../../../shared/worktree/host-qualified-identity'
import { parseWorkspaceKey } from '../../../../shared/workspace/identity/workspace-scope'
import { releaseMatchingLineage } from './workspace-lineage-release'
import {
  isCrossStoreWorkspaceLineage,
  validCrossStoreLineage
} from '../../../../shared/worktree/lineage/cross-store-lineage-records'
import { ownsRawIdBucket } from './metadata-lineage-operations'
import type { StoreRuntimeState } from '../store-runtime-state'
import type { WriteSchedulingOperations } from '../profile-writing/write-scheduling'

type CrossStoreLineageRuntime = Pick<StoreRuntimeState, 'state'>

/** Parents saved in another Orca store, keyed and maintained by the child only. */
export class CrossStoreLineagePersistence {
  constructor(
    private readonly runtime: CrossStoreLineageRuntime,
    private readonly scheduling: WriteSchedulingOperations
  ) {}

  getCrossStoreWorkspaceLineage(
    childWorkspaceKey: WorkspaceKey
  ): CrossStoreWorkspaceLineage | undefined {
    if (getWorkspaceLineagePolicy(this.runtime.state.settings) === 'same-project') {
      return undefined
    }
    const saved = this.runtime.state.crossStoreLineageByChildKey
    const entry =
      saved && Object.hasOwn(saved, childWorkspaceKey) ? saved[childWorkspaceKey] : undefined
    return isCrossStoreWorkspaceLineage(entry) && entry.childWorkspaceKey === childWorkspaceKey
      ? entry
      : undefined
  }

  getAllCrossStoreWorkspaceLineage(): Record<WorkspaceKey, CrossStoreWorkspaceLineage> {
    if (getWorkspaceLineagePolicy(this.runtime.state.settings) === 'same-project') {
      return {}
    }
    return validCrossStoreLineage(this.runtime.state.crossStoreLineageByChildKey)
  }

  /** Replaces the child's same-store parent; undefined when another host owns its raw-ID bucket. */
  setCrossStoreWorkspaceLineage(
    lineage: CrossStoreWorkspaceLineage,
    childHostId: ExecutionHostId
  ): CrossStoreWorkspaceLineage | undefined {
    const { state } = this.runtime
    if (getWorkspaceLineagePolicy(state.settings) === 'same-project') {
      if (lineage.capture.confidence === 'inferred') {
        return undefined
      }
      throw new WorkspaceLineagePolicyError(
        'LINEAGE_PARENT_CONTEXT_CONFLICT',
        PROJECT_LINEAGE_CONFLICT_MESSAGE
      )
    }
    if (!ownsChildBucket(state, lineage.childWorkspaceKey, childHostId)) {
      return undefined
    }
    const child = parseWorkspaceKey(lineage.childWorkspaceKey)
    if (child?.type === 'worktree') {
      delete state.worktreeLineageById[child.worktreeId]
    }
    delete state.workspaceLineageByChildKey[lineage.childWorkspaceKey]
    state.crossStoreLineageByChildKey ??= {}
    state.crossStoreLineageByChildKey[lineage.childWorkspaceKey] = lineage
    this.scheduling.scheduleSave(WORKSPACE_LINEAGE_DOMAINS)
    return lineage
  }

  /** Drops the links that match; returns the children it released. */
  removeCrossStoreWorkspaceLineage(
    matches: (lineage: CrossStoreWorkspaceLineage) => boolean
  ): WorkspaceKey[] {
    const saved = this.runtime.state.crossStoreLineageByChildKey
    const all = Object.values(validCrossStoreLineage(saved))
    return releaseMatchingLineage(saved, all, matches, () =>
      this.scheduling.scheduleSave(WORKSPACE_LINEAGE_DOMAINS)
    )
  }
}

function ownsChildBucket(
  state: CrossStoreLineageRuntime['state'],
  childWorkspaceKey: WorkspaceKey,
  childHostId: ExecutionHostId
): boolean {
  const child = parseWorkspaceKey(childWorkspaceKey)
  return (
    child?.type !== 'worktree' ||
    ownsRawIdBucket(state, hostWorktreeTarget({ id: child.worktreeId, hostId: childHostId }))
  )
}
