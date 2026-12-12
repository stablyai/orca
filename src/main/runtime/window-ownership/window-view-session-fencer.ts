import {
  MAIN_WINDOW_KEY,
  type WindowOwnershipView
} from '../../../shared/window-ownership/window-claims'
import type { WorkspaceSessionEntriesPatch } from '../../../shared/workspace-session/workspace-session-entries-patch'
import type {
  WorkspaceSessionPatch,
  WorkspaceSessionState
} from '../../../shared/workspace-session/workspace-session-state-types'
import { CloseIntentProvenanceTracker } from './window-view-close-intent-provenance'
import {
  resolveSessionWriteOwnerGate,
  type RuntimeRehydrationReader
} from './runtime-rehydration-barrier'
import type { WorkspaceOwnerLookup } from './window-view-record-fence'
import { fenceWindowViewRecord, type WorkspaceShareLookup } from './window-view-split-fence'
import type { SavedPartitionCacheOwner } from '../terminal/surface/saved-partition-layout-cache'
import { fenceWindowSessionEntriesPatch } from './window-view-entries-fence'
import {
  fenceWindowSessionPatch,
  fenceWindowSessionStateSave,
  type FencedWindowViewUpdate
} from './window-view-save-fence'

export type WindowSessionOwnershipAdapter = {
  readonly ownerOf: WorkspaceOwnerLookup
  /** Stage 2: a split workspace's view is written per group (§3.3). */
  readonly shareOf?: WorkspaceShareLookup
  readonly hasSecondaryClaims: () => boolean
  readonly updateWindowView: (windowKey: string, update: Partial<WindowOwnershipView>) => void
  readonly runtimeRehydration?: RuntimeRehydrationReader
}

const SINGLE_WINDOW_OWNERSHIP: WindowSessionOwnershipAdapter = {
  ownerOf: () => MAIN_WINDOW_KEY,
  hasSecondaryClaims: () => false,
  updateWindowView: () => {}
}

/** Bound view-save fence helpers that also forward non-main selection updates to windowOwnership. */
export function createWindowSessionFencer(
  ownership: WindowSessionOwnershipAdapter = SINGLE_WINDOW_OWNERSHIP,
  cacheOwner?: SavedPartitionCacheOwner | null
) {
  const closeIntentProvenance = new CloseIntentProvenanceTracker()
  const apply = (key: string, update: FencedWindowViewUpdate | null): void => {
    if (update && key !== MAIN_WINDOW_KEY) {
      ownership.updateWindowView(key, update)
    }
  }
  const ownerOf: WorkspaceOwnerLookup = (ws) => ownership.ownerOf(ws)
  const hasSecondary = (): boolean => ownership.hasSecondaryClaims()
  const ownerLookupForWrite = (key: string, hostId: string | null | undefined) =>
    resolveSessionWriteOwnerGate({
      senderWindowKey: key,
      hostId,
      ownerOf,
      hasSecondaryClaims: hasSecondary(),
      runtimeRehydration: ownership.runtimeRehydration
    })
  return {
    noteHydrated: (key: string, session: WorkspaceSessionState): void => {
      closeIntentProvenance.noteHydrated(key, session)
    },
    fenceState: (
      stored: WorkspaceSessionState,
      incoming: WorkspaceSessionState,
      hostId: string | null | undefined,
      key: string,
      onForeignRejected?: () => void
    ): WorkspaceSessionState => {
      const gate = ownerLookupForWrite(key, hostId)
      const r = fenceWindowSessionStateSave(
        stored,
        incoming,
        hostId,
        key,
        gate.ownerOf,
        gate.hasSecondaryOrBarrier,
        closeIntentProvenance,
        gate.canDropStoredWorkspace
      )
      if (r.rejectedForeignWrite) {
        onForeignRejected?.()
      }
      apply(key, r.windowViewUpdate)
      return r.state
    },
    fencePatch: (
      stored: WorkspaceSessionState,
      incoming: WorkspaceSessionPatch,
      hostId: string | null | undefined,
      key: string,
      onForeignRejected?: () => void
    ): WorkspaceSessionPatch => {
      const gate = ownerLookupForWrite(key, hostId)
      const r = fenceWindowSessionPatch(
        stored,
        incoming,
        hostId,
        key,
        gate.ownerOf,
        gate.hasSecondaryOrBarrier,
        closeIntentProvenance,
        gate.canDropStoredWorkspace
      )
      if (r.rejectedForeignWrite) {
        onForeignRejected?.()
      }
      apply(key, r.windowViewUpdate)
      return r.patch
    },
    fenceEntriesPatch: (
      stored: WorkspaceSessionState,
      incoming: WorkspaceSessionEntriesPatch,
      hostId: string | null | undefined,
      key: string,
      onForeignRejected?: () => void
    ): WorkspaceSessionEntriesPatch => {
      const gate = ownerLookupForWrite(key, hostId)
      const r = fenceWindowSessionEntriesPatch(
        stored,
        incoming,
        hostId,
        key,
        gate.ownerOf,
        gate.hasSecondaryOrBarrier,
        closeIntentProvenance,
        gate.canDropStoredWorkspace
      )
      if (r.rejectedForeignWrite) {
        onForeignRejected?.()
      }
      apply(key, r.windowViewUpdate)
      return r.entriesPatch
    },
    fenceView: (
      stored: WorkspaceSessionState,
      record: Parameters<typeof fenceWindowViewRecord>[1],
      hostId: string | null | undefined,
      key: string
    ) => {
      const gate = ownerLookupForWrite(key, hostId)
      const gatedShareOf =
        ownership.shareOf &&
        ((windowKey: string, ws: Parameters<WorkspaceOwnerLookup>[0]) =>
          ownership.runtimeRehydration?.isAwaitingRehydration(windowKey, ws)
            ? ({ kind: 'none' } as const)
            : ownership.shareOf!(windowKey, ws))
      return fenceWindowViewRecord(
        stored,
        record,
        hostId,
        key,
        gate.ownerOf,
        gate.hasSecondaryOrBarrier,
        gatedShareOf,
        cacheOwner,
        gate.canDropStoredWorkspace
      )
    }
  }
}
