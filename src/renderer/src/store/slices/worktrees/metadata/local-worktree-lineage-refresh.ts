import type {
  WorkspaceLineage,
  WorktreeLineage
} from '../../../../../../shared/worktree/lineage-types'
import { callRuntimeRpc } from '../../../../runtime/rpc/calls/runtime-rpc-call'
import type { RuntimeClientTarget } from '../../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import type { HostLineageList } from './cross-store-lineage-state'
import type { BackgroundRuntimeRefreshOptions } from '../listing/worktree-slice-types'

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

type LocalLineageRefreshEntry = {
  appliedRevision?: string
  appliedWorktreeLineage?: Readonly<Record<string, WorktreeLineage>>
  appliedWorkspaceLineage?: Readonly<Record<string, WorkspaceLineage>>
  inFlight: Promise<void> | null
  rerunRequested: boolean
}

type LocalLineageReader = () => {
  worktreeLineageById: Readonly<Record<string, WorktreeLineage>>
  workspaceLineageByChildKey: Readonly<Record<string, WorkspaceLineage>>
}

const localLineageRefreshByStore = new WeakMap<LocalLineageReader, LocalLineageRefreshEntry>()

function getLocalLineageRefreshEntry(
  getCurrentLineage: LocalLineageReader
): LocalLineageRefreshEntry {
  let entry = localLineageRefreshByStore.get(getCurrentLineage)
  if (!entry) {
    entry = { inFlight: null, rerunRequested: false }
    localLineageRefreshByStore.set(getCurrentLineage, entry)
  }
  return entry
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

/** Coalesce concurrent local lineage bursts per store reader and gate repeat IPC reads on the store's revision token. */
export async function runCoalescedLocalLineageRefresh(
  getCurrentLineage: LocalLineageReader,
  runOnce: (sinceRevision: string | undefined) => Promise<string | undefined>
): Promise<void> {
  const entry = getLocalLineageRefreshEntry(getCurrentLineage)
  if (entry.inFlight) {
    entry.rerunRequested = true
    await entry.inFlight
    if (entry.inFlight) {
      await entry.inFlight
    }
    return
  }
  let flight: Promise<void> | null = null
  flight = (async () => {
    try {
      do {
        entry.rerunRequested = false
        const currentBefore = getCurrentLineage()
        // If store state was reset or mutated externally since the last applied revision, fetch fresh.
        const sinceRevision =
          entry.appliedRevision !== undefined &&
          currentBefore.worktreeLineageById === entry.appliedWorktreeLineage &&
          currentBefore.workspaceLineageByChildKey === entry.appliedWorkspaceLineage
            ? entry.appliedRevision
            : undefined
        const nextRevision = await runOnce(sinceRevision)
        const currentAfter = getCurrentLineage()
        entry.appliedRevision = nextRevision
        entry.appliedWorktreeLineage = currentAfter.worktreeLineageById
        entry.appliedWorkspaceLineage = currentAfter.workspaceLineageByChildKey
      } while (entry.rerunRequested)
    } finally {
      entry.rerunRequested = false
      if (entry.inFlight === flight) {
        entry.inFlight = null
      }
    }
  })()
  entry.inFlight = flight
  await flight
}
