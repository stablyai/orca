import type { WorkspaceShareLookup } from '../runtime/window-ownership/window-view-split-fence'
import {
  LOCAL_EXECUTION_HOST_ID,
  normalizeExecutionHostId,
  type ExecutionHostId
} from '../../shared/execution-host/execution-host'
import { recordSessionWriteTrace } from '../ipc/session-write-trace'
import type { WindowWriteAttribution } from '../observability/window-write-attribution'
import type { PersistedUIState } from '../../shared/orca-profiles/persisted-ui-state-types'
import type { WorkspaceSessionState } from '../../shared/workspace-session/workspace-session-state-types'
import type { Store } from '../persistence/loading-store/store'
import { isFrozenOrcadSourceSessionPartition } from '../persistence/migrating-orcad-catalog/source/catalog/orcad-source-visibility'
import { isWslMoveWindowWriteHeld } from '../persistence/moving-wsl-projects/quiescence/wsl-move-window-write-hold'
import type { ReconnectFactsFor } from '../persistence/window-save-view'
import type { WrittenWorkspaceScope } from '../persistence/loading-store/workspace-sessions/workspace-session-write-listeners'
import { parseWindowViewRecord } from '../../shared/workspace-layout/persistence/window-view-record'
import { stagedSessionForMain, type QuitResumeRecordsFor } from './renderer-shutdown-main-stage'
import { formatShutdownCheckpointFailureReason } from '../../shared/app-lifecycle/shutdown/renderer-shutdown-events'
import { windowSaveKeepingRelayOwnership } from '../persistence/window-save-relay-ownership'
import { windowSessionWrite, withoutTeammateWindowView } from '../persistence/window-session-write'
import {
  MAIN_WINDOW_KEY,
  type WindowOwnershipView,
  type WorkspaceIdentity
} from '../../shared/window-ownership/window-claims'
import {
  fenceWindowSessionStateSave,
  fenceWindowViewRecord
} from '../runtime/window-ownership/window-view-save-fence'
import {
  resolveSessionWriteOwnerGate,
  type RuntimeRehydrationReader
} from '../runtime/window-ownership/runtime-rehydration-barrier'

export type RendererShutdownCapture = {
  /** `view`: on main-owned layouts, the window's view record of the partition (its saves carry no layout fields). */
  sessions: { state: WorkspaceSessionState; hostId?: ExecutionHostId; view?: unknown }[]
  ui: Partial<PersistedUIState>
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

/** Matches the will-quit teardown budget so a stalled disk can't strand a restart. */
export const SHUTDOWN_CHECKPOINT_FLUSH_DEADLINE_MS = 20_000

function flushStagedStateWithDeadline(store: Store): Promise<ShutdownCheckpointResult> {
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
  const flush = store
    .flushPendingOrThrowAsync({
      signal: controller.signal,
      drainToStableGeneration: false
    })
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
  ownershipFence?: ShutdownCheckpointOwnershipFence
): RendererShutdownCheckpointService {
  return {
    stage(capture, senderWindowKey = MAIN_WINDOW_KEY, writer) {
      const attribution: WindowWriteAttribution = writer ?? { windowKey: senderWindowKey }
      try {
        // A window a WSL move rewrote under is stale; main reloads it and keeps what is on disk.
        const sessions = isWslMoveWindowWriteHeld()
          ? []
          : capture.sessions.map(({ state, hostId, view }) => ({
              state: windowSaveKeepingRelayOwnership(
                store.getWorkspaceSession(hostId),
                state,
                'set'
              ),
              hostId,
              view
            }))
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
            store.stageWorkspaceSessionBeforeUnload(item.session, item.hostId, item.written)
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
          const resolvedHost = normalizeExecutionHostId(hostId) ?? LOCAL_EXECUTION_HOST_ID
          if (seenHosts.has(resolvedHost)) {
            flushPending()
          }
          // The same boundary as every window save: no teammates' partition, no view's entries.
          const stored = store.getWorkspaceSession(hostId)
          const state =
            !isFrozenOrcadSourceSessionPartition(store, hostId) &&
            windowSessionWrite(hostId, windowState, stored)
          if (state) {
            const secondaryClaims = ownershipFence?.hasSecondaryClaims?.()
            const gate = ownershipFence
              ? resolveSessionWriteOwnerGate({
                  senderWindowKey,
                  hostId,
                  ownerOf: ownershipFence.ownerOf,
                  hasSecondaryClaims: secondaryClaims,
                  runtimeRehydration: ownershipFence.runtimeRehydration
                })
              : null
            let rejectedForeign = false
            const fencedState =
              ownershipFence && gate
                ? (() => {
                    const fenced = fenceWindowSessionStateSave(
                      stored,
                      state,
                      hostId,
                      senderWindowKey,
                      gate.ownerOf,
                      gate.hasSecondaryOrBarrier,
                      undefined,
                      gate.canDropStoredWorkspace
                    )
                    rejectedForeign = fenced.rejectedForeignWrite
                    if (fenced.windowViewUpdate && senderWindowKey !== MAIN_WINDOW_KEY) {
                      ownershipFence.updateWindowView(senderWindowKey, fenced.windowViewUpdate)
                    }
                    return fenced.state
                  })()
                : state
            const parsedView = withoutTeammateWindowView(parseWindowViewRecord(view))
            const gatedShareOf =
              ownershipFence?.shareOf &&
              ((windowKey: string, ws: WorkspaceIdentity) =>
                ownershipFence.runtimeRehydration?.isAwaitingRehydration(windowKey, ws)
                  ? ({ kind: 'none' } as const)
                  : ownershipFence.shareOf!(windowKey, ws))
            const fencedView =
              ownershipFence && gate
                ? fenceWindowViewRecord(
                    stored,
                    parsedView,
                    hostId,
                    senderWindowKey,
                    gate.ownerOf,
                    gate.hasSecondaryOrBarrier,
                    gatedShareOf,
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
              session: staged.session,
              written: staged.written,
              rejectedForeign
            })
          }
        }
        flushPending()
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
      return { staged: { ok: true }, durable: flushStagedStateWithDeadline(store) }
    }
  }
}
