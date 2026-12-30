import type { WorkspaceShareLookup } from '../runtime/window-ownership/window-view/window-view-split-fence'
import {
  LOCAL_EXECUTION_HOST_ID,
  normalizeExecutionHostId,
  type ExecutionHostId
} from '#shared/execution-host/execution-host'
import { recordSessionWriteTrace } from '../observability/session-write-trace'
import type { WindowWriteAttribution } from '../observability/window-write-attribution'
import type { PersistedUIState } from '#shared/orca-profiles/persisted-ui-state-types'
import type { PureClientDesktopOverlayPatch } from '#shared/workspace-session/pure-client-desktop-overlay'
import type { WorkspaceSessionState } from '#shared/workspace-session/workspace-session-state-types'
import type { Store } from '../persistence/loading-store/store'
import { isFrozenOrcadSourceSessionPartition } from '../persistence/migrating-orcad-catalog/source/catalog/orcad-source-visibility'
import {
  isWslMoveUnsavedTextSaved,
  isWslMoveWindowWriteHeld
} from '../persistence/moving-wsl-projects/quiescence/wsl-move-window-write-hold'
import { openFilesWithUnsavedText } from '../persistence/moving-wsl-projects/terminal-state/wsl-move-unsaved-text'
import type { ReconnectFactsFor } from '../persistence/window-save-view'
import type { WrittenWorkspaceScope } from '../persistence/loading-store/workspace-sessions/workspace-session-write-listeners'
import { parseWindowViewRecord } from '#shared/workspace-layout/persistence/window-view-record'
import { SHUTDOWN_CHECKPOINT_FLUSH_DEADLINE_MS } from './renderer-shutdown-checkpoint-constants'
import { stagedSessionForMain, type QuitResumeRecordsFor } from './renderer-shutdown-main-stage'
import { formatShutdownCheckpointFailureReason } from '#shared/app-lifecycle/shutdown/renderer-shutdown-events'
import {
  checkpointHistoryFilters,
  windowSessionWrite,
  withoutTeammateWindowView
} from '../persistence/window-session-write'
import {
  MAIN_WINDOW_KEY,
  type WindowOwnershipView,
  type WorkspaceIdentity
} from '#shared/window-ownership/window-claims'
import {
  fenceWindowSessionStateSave,
  fenceWindowViewRecord
} from '../runtime/window-ownership/window-view/window-view-save-fence'
import {
  resolveSessionWriteOwnerGate,
  type RuntimeRehydrationReader
} from '../runtime/window-ownership/runtime-rehydration-barrier'
import type { RemoteServerLayoutManager } from '../runtime/workspace-layout/remote-server-layout-client'
import { applyRemoteDesktopOverlayPatch } from '../runtime/workspace-layout/remote-server-overlay-drafts'

export type RendererShutdownCapture = {
  /** `view`: on main-owned layouts, the window's view record of the partition (its saves carry no layout fields). */
  sessions: { state: WorkspaceSessionState; hostId?: ExecutionHostId; view?: unknown }[]
  ui: Partial<PersistedUIState>
  pureClientOverlays?: readonly {
    environmentId: string
    patch: PureClientDesktopOverlayPatch
  }[]
}

export type ShutdownCheckpointPureClientPartitions = {
  isRuntimePartitionFrozen: (hostId: string | null | undefined) => boolean
  stageDesktopOverlayPatch: (
    environmentId: string,
    windowKey: string,
    patch: PureClientDesktopOverlayPatch
  ) => boolean
  ready: () => Promise<void>
  flushPendingOverlayOrThrow: () => void
}

export function createShutdownCheckpointPureClientPartitions(
  layouts: Pick<RemoteServerLayoutManager, 'isRuntimePartitionFrozen' | 'partitions'> &
    Parameters<typeof applyRemoteDesktopOverlayPatch>[0]
): ShutdownCheckpointPureClientPartitions {
  return {
    isRuntimePartitionFrozen: (hostId) => layouts.isRuntimePartitionFrozen(hostId),
    stageDesktopOverlayPatch: (environmentId, windowKey, patch) =>
      layouts.partitions.isAcceptingDesktopOverlay(environmentId)
        ? (applyRemoteDesktopOverlayPatch(layouts, environmentId, windowKey, patch), true)
        : false,
    ready: () => layouts.partitions.ready(),
    flushPendingOverlayOrThrow: () => layouts.partitions.overlay.flushPendingOrThrow()
  }
}

export type ShutdownCheckpointResult = { ok: boolean }

export type RendererCheckpointStage = {
  staged: { ok: true } | { ok: false; error: string }
  durable: Promise<ShutdownCheckpointResult>
}

export type RendererShutdownCheckpointService = {
  stage(
    capture: RendererShutdownCapture,
    senderWindowKey?: string,
    writer?: WindowWriteAttribution
  ): RendererCheckpointStage
}

export type ShutdownCheckpointOwnershipFence = {
  ownerOf: (workspace: WorkspaceIdentity) => string
  shareOf?: WorkspaceShareLookup
  updateWindowView: (windowKey: string, update: Partial<WindowOwnershipView>) => void
  hasSecondaryClaims?: () => boolean
  runtimeRehydration?: RuntimeRehydrationReader
}

export type { QuitResumeRecordsFor }

export { SHUTDOWN_CHECKPOINT_FLUSH_DEADLINE_MS }

function flushStagedStateWithDeadline(
  store: Store,
  pureClientPartitions?: ShutdownCheckpointPureClientPartitions
): Promise<ShutdownCheckpointResult> {
  const controller = new AbortController()
  let timer: ReturnType<typeof setTimeout> | null = null
  const deadline = new Promise<ShutdownCheckpointResult>((resolve) => {
    timer = setTimeout(() => {
      controller.abort()
      console.error('[app] Timed out persisting staged renderer state')
      resolve({ ok: false })
    }, SHUTDOWN_CHECKPOINT_FLUSH_DEADLINE_MS)
  })
  // Retry superseded staged writes without chasing unrelated mutations beyond the shutdown deadline.
  // Skip synchronous leaf entry hashing here; if shutdown is cancelled or non-quit, the sliced seeder catches up.
  const flush = Promise.all([
    store.flushPendingOrThrowAsync({ signal: controller.signal, drainToStableGeneration: false }),
    pureClientPartitions?.ready().then(() => {
      controller.signal.throwIfAborted()
      pureClientPartitions.flushPendingOverlayOrThrow()
    })
  ])
    .then((): ShutdownCheckpointResult => ({ ok: true }))
    .catch((error): ShutdownCheckpointResult => {
      console.error('[app] Failed to persist staged renderer state:', error)
      return { ok: false }
    })
  return Promise.race([flush, deadline]).finally(() => {
    if (timer) {
      clearTimeout(timer)
    }
  })
}

/** Stages synchronously so beforeunload can answer; durability is joined separately. */
export function createRendererShutdownCheckpointService(
  store: Store,
  quitResumeRecordsFor: QuitResumeRecordsFor = () => [],
  reconnectFactsFor?: ReconnectFactsFor,
  ownershipFence?: ShutdownCheckpointOwnershipFence,
  pureClientPartitions?: ShutdownCheckpointPureClientPartitions
): RendererShutdownCheckpointService {
  return {
    stage(capture, senderWindowKey = MAIN_WINDOW_KEY, writer) {
      const attribution: WindowWriteAttribution = writer ?? { windowKey: senderWindowKey }
      try {
        // A window a WSL move rewrote under is stale; main reloads it and keeps what is on disk.
        const textOnly = isWslMoveUnsavedTextSaved()
        const sessions = isWslMoveWindowWriteHeld() && !textOnly ? [] : capture.sessions
        // Prepare distinct partitions before staging so staging partition i does not invalidate
        // TerminalSurfaceIndex or saved-partition caches before partition i+1 captures quit records.
        type PendingStage = {
          hostId: ExecutionHostId | undefined
          session: WorkspaceSessionState
          written: WrittenWorkspaceScope | undefined
          rejectedForeign: boolean
        }
        const pending: PendingStage[] = []
        const seenHosts = new Set<ExecutionHostId>()
        const flushPending = (): void => {
          for (const item of pending) {
            store.parts.sessionSnapshots.stageWorkspaceSessionBeforeUnload(
              item.session,
              item.hostId,
              item.written
            )
            recordSessionWriteTrace({
              op: 'shutdown-stage',
              hostId: item.hostId,
              outcome: 'applied',
              sender: attribution,
              rejectedForeign: item.rejectedForeign
            })
          }
          pending.length = 0
          seenHosts.clear()
        }
        for (const { state: windowState, hostId, view } of sessions) {
          if (pureClientPartitions?.isRuntimePartitionFrozen(hostId)) {
            recordSessionWriteTrace({
              op: 'shutdown-stage',
              hostId,
              outcome: 'skipped',
              sender: attribution
            })
            continue
          }
          const resolvedHost = normalizeExecutionHostId(hostId) ?? LOCAL_EXECUTION_HOST_ID
          if (seenHosts.has(resolvedHost)) {
            flushPending()
          }
          // The same boundary as every window save: no teammates' partition, no view's entries.
          const stored = store.getWorkspaceSession(hostId)
          const own =
            !isFrozenOrcadSourceSessionPartition(store, hostId) &&
            windowSessionWrite(hostId, windowState, stored)
          if (own) {
            const state =
              !textOnly && resolvedHost === LOCAL_EXECUTION_HOST_ID
                ? (checkpointHistoryFilters.get(store)?.(own, senderWindowKey) ?? own)
                : own
            const secondaryClaims = ownershipFence?.hasSecondaryClaims?.()
            const gate = ownershipFence
              ? resolveSessionWriteOwnerGate({
                  senderWindowKey,
                  hostId,
                  ownerOf: ownershipFence.ownerOf,
                  shareOf: ownershipFence.shareOf,
                  hasSecondaryClaims: secondaryClaims,
                  runtimeRehydration: ownershipFence.runtimeRehydration
                })
              : null
            let rejectedForeign = false
            const fencedState =
              ownershipFence && gate
                ? (() => {
                    const fenced = fenceWindowSessionStateSave({
                      stored,
                      incoming: state,
                      hostId,
                      senderWindowKey,
                      ownerOf: gate.ownerOf,
                      hasSecondaryClaims: gate.hasSecondaryOrBarrier,
                      shareOf: gate.shareOf,
                      canDropStoredWorkspace: gate.canDropStoredWorkspace
                    })
                    rejectedForeign = fenced.rejectedForeignWrite
                    if (fenced.windowViewUpdate && senderWindowKey !== MAIN_WINDOW_KEY) {
                      ownershipFence.updateWindowView(senderWindowKey, fenced.windowViewUpdate)
                    }
                    return fenced.state
                  })()
                : state
            const parsedView = withoutTeammateWindowView(parseWindowViewRecord(view))
            const fencedView =
              ownershipFence && gate
                ? fenceWindowViewRecord(
                    stored,
                    parsedView,
                    hostId,
                    senderWindowKey,
                    gate.ownerOf,
                    gate.hasSecondaryOrBarrier,
                    gate.shareOf,
                    store,
                    gate.canDropStoredWorkspace
                  )
                : parsedView
            const staged = stagedSessionForMain(
              store,
              fencedState,
              hostId,
              fencedView,
              quitResumeRecordsFor,
              reconnectFactsFor
            )
            if (staged.unchanged) {
              recordSessionWriteTrace({
                op: 'shutdown-stage',
                hostId,
                outcome: 'unchanged',
                sender: attribution,
                rejectedForeign
              })
              continue
            }
            seenHosts.add(resolvedHost)
            pending.push({
              hostId,
              session: textOnly
                ? {
                    ...stored,
                    openFilesByWorktree: openFilesWithUnsavedText(
                      stored.openFilesByWorktree,
                      staged.session.openFilesByWorktree
                    )
                  }
                : staged.session,
              written: staged.written,
              rejectedForeign
            })
          }
        }
        flushPending()
        for (const { environmentId, patch } of capture.pureClientOverlays ?? []) {
          if (
            !pureClientPartitions?.stageDesktopOverlayPatch(environmentId, senderWindowKey, patch)
          ) {
            throw new Error(`Pure-client desktop overlay refused for ${environmentId}`)
          }
        }
        if (!isWslMoveWindowWriteHeld() && senderWindowKey === MAIN_WINDOW_KEY) {
          store.updateUI(capture.ui)
        }
      } catch (stagingError) {
        console.error('[app] Failed to stage renderer state before unload:', stagingError)
        // Main's console is not persisted in packaged builds; the renderer toast is the only place users see the cause.
        return {
          staged: { ok: false, error: formatShutdownCheckpointFailureReason(stagingError) },
          durable: Promise.resolve({ ok: false })
        }
      }
      return {
        staged: { ok: true },
        durable: flushStagedStateWithDeadline(store, pureClientPartitions)
      }
    }
  }
}
