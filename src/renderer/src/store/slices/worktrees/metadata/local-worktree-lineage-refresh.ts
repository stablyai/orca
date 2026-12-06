import type {
  WorkspaceLineage,
  WorktreeLineage
} from '../../../../../../shared/worktree/lineage-types'
import { callRuntimeRpc } from '../../../../runtime/rpc/calls/runtime-rpc-call'
import type { RuntimeClientTarget } from '../../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import type { HostLineageList } from './cross-store-lineage-state'
import type { BackgroundRuntimeRefreshOptions } from '../listing/worktree-slice-types'
import type { AppState } from '../../../types'
import {
  selectDetectedWorktreesByRepo,
  selectWorktreesByRepo
} from '../../../workspaces/catalog/workspace-record-fields'

export type LineageFetchResult =
  | { unchanged: true; revision?: string }
  | { unchanged: false; revision?: string; list: HostLineageList }

type LineageListResponse = {
  unchanged?: boolean
  revision?: string
  lineage?: Record<string, WorktreeLineage>
  workspaceLineage?: Record<string, WorkspaceLineage>
  crossStoreLineage?: Record<string, unknown>
  installationId?: string
}

/** The lineage maps plus every store input the host merge reads to attribute rows to hosts. */
export type LocalLineageMergeInputs = Pick<
  AppState,
  | 'worktreeLineageById'
  | 'workspaceLineageByChildKey'
  | 'repos'
  | 'settings'
  | 'worktreesByRepo'
  | 'detectedWorktreesByRepo'
>

type LocalLineageReader = () => LocalLineageMergeInputs

/** Identities of the merge inputs only, so a recorded snapshot never retains a superseded store state. */
type MergeInputSnapshot = {
  worktreeLineage: LocalLineageMergeInputs['worktreeLineageById']
  workspaceLineage: LocalLineageMergeInputs['workspaceLineageByChildKey']
  repos: LocalLineageMergeInputs['repos']
  settings: LocalLineageMergeInputs['settings']
  listedWorktrees: unknown
  detectedWorktrees: unknown
}

type AppliedLocalLineage = {
  revision: string
  inputs: MergeInputSnapshot
}

function snapshotMergeInputs(state: LocalLineageMergeInputs): MergeInputSnapshot {
  return {
    worktreeLineage: state.worktreeLineageById,
    workspaceLineage: state.workspaceLineageByChildKey,
    repos: state.repos,
    settings: state.settings,
    listedWorktrees: selectWorktreesByRepo(state),
    detectedWorktrees: selectDetectedWorktreesByRepo(state)
  }
}

function hostAttributionUnchanged(
  applied: MergeInputSnapshot,
  current: MergeInputSnapshot
): boolean {
  return (
    current.repos === applied.repos &&
    current.listedWorktrees === applied.listedWorktrees &&
    current.detectedWorktrees === applied.detectedWorktrees &&
    current.settings === applied.settings
  )
}

type LocalLineageRefreshEntry = {
  applied: AppliedLocalLineage | null
  inFlight: Promise<void> | null
  rerunRequested: boolean
}

const localLineageRefreshByStore = new WeakMap<LocalLineageReader, LocalLineageRefreshEntry>()

function getLocalLineageRefreshEntry(getMergeInputs: LocalLineageReader): LocalLineageRefreshEntry {
  let entry = localLineageRefreshByStore.get(getMergeInputs)
  if (!entry) {
    entry = { applied: null, inFlight: null, rerunRequested: false }
    localLineageRefreshByStore.set(getMergeInputs, entry)
  }
  return entry
}

/** Re-merging the applied reply would be a no-op only while none of the merge's inputs moved. */
function mergeInputsUnchanged(applied: MergeInputSnapshot, current: MergeInputSnapshot): boolean {
  return (
    current.worktreeLineage === applied.worktreeLineage &&
    current.workspaceLineage === applied.workspaceLineage &&
    hostAttributionUnchanged(applied, current)
  )
}

function normalizeLineageResponse(
  value: Record<string, WorktreeLineage> | LineageListResponse,
  sinceRevision?: string
): LineageFetchResult {
  if (
    typeof value === 'object' &&
    value !== null &&
    'unchanged' in value &&
    value.unchanged === true
  ) {
    return {
      unchanged: true,
      revision: typeof value.revision === 'string' ? value.revision : sinceRevision
    }
  }
  const hasEnvelope = Object.hasOwn(value, 'lineage') || Object.hasOwn(value, 'workspaceLineage')
  const envelope = value as LineageListResponse
  return {
    unchanged: false,
    ...(hasEnvelope && typeof envelope.revision === 'string'
      ? { revision: envelope.revision }
      : {}),
    list: hasEnvelope
      ? {
          worktreeLineageById: envelope.lineage ?? {},
          workspaceLineageByChildKey: envelope.workspaceLineage ?? {},
          crossStoreLineageByChildKey: envelope.crossStoreLineage,
          installationId: envelope.installationId
        }
      : {
          worktreeLineageById: value as Record<string, WorktreeLineage>,
          workspaceLineageByChildKey: {}
        }
  }
}

export async function fetchWorktreeLineagePayload(
  target: RuntimeClientTarget,
  options: BackgroundRuntimeRefreshOptions = {},
  sinceRevision?: string
): Promise<LineageFetchResult> {
  if (target.kind === 'local') {
    const response =
      sinceRevision !== undefined
        ? await window.api.worktrees.listLineage({ sinceRevision })
        : await window.api.worktrees.listLineage()
    return normalizeLineageResponse(response, sinceRevision)
  }
  return normalizeLineageResponse(
    await callRuntimeRpc<LineageListResponse>(target, 'worktree.lineageList', undefined, {
      timeoutMs: 15_000,
      reuseRecentCompatibilityFailure: options.reuseRecentCompatibilityFailure
    })
  )
}

async function runLocalLineageRefreshLoop(
  entry: LocalLineageRefreshEntry,
  getMergeInputs: LocalLineageReader,
  runOnce: (sinceRevision: string | undefined) => Promise<string | undefined>
): Promise<void> {
  try {
    do {
      entry.rerunRequested = false
      const applied = entry.applied
      const atRequestStart = snapshotMergeInputs(getMergeInputs())
      const sinceRevision =
        applied && mergeInputsUnchanged(applied.inputs, atRequestStart)
          ? applied.revision
          : undefined
      const revision = await runOnce(sinceRevision)
      const inputs = snapshotMergeInputs(getMergeInputs())
      // An unchanged reply skips the merge, so attribution that moved mid-request is unproven.
      entry.applied =
        revision !== undefined && hostAttributionUnchanged(atRequestStart, inputs)
          ? { revision, inputs }
          : null
    } while (entry.rerunRequested)
  } finally {
    entry.rerunRequested = false
    // Cleared as the loop exits, so a caller arriving before the leader resumes starts its own read.
    entry.inFlight = null
  }
}

/** Coalesce concurrent local lineage bursts per store reader and gate repeat IPC reads on the store's revision token. */
export async function runCoalescedLocalLineageRefresh(
  getMergeInputs: LocalLineageReader,
  runOnce: (sinceRevision: string | undefined) => Promise<string | undefined>
): Promise<void> {
  const entry = getLocalLineageRefreshEntry(getMergeInputs)
  if (entry.inFlight) {
    entry.rerunRequested = true
    await entry.inFlight
    return
  }
  const flight = runLocalLineageRefreshLoop(entry, getMergeInputs, runOnce)
  entry.inFlight = flight
  try {
    await flight
  } finally {
    if (entry.inFlight === flight) {
      entry.inFlight = null
    }
  }
}
