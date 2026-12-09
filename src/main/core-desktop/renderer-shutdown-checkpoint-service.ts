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
import { ORCA_LAYOUT_OWNER_IS_MAIN } from '../../shared/workspace-layout/layout-owner-switch'
import { formatShutdownCheckpointFailureReason } from '../../shared/app-lifecycle/shutdown/renderer-shutdown-events'
import type { DesktopRelayWrite } from '../../shared/workspace-session/desktop-relay-write'
import { windowSaveKeepingRelayOwnership } from '../persistence/window-save-relay-ownership'
import { windowSessionWrite, withoutTeammateWindowView } from '../persistence/window-session-write'
import { applyDesktopRelayWrite } from '../../shared/workspace-session/desktop-relay-ownership'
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
  /** A window that sends relay ids by ownership leaves them out of `sessions` and sends them here. */
  desktopRelays?: DesktopRelayWrite['hosts']
}

/** Each partition to stage with the window's relay ids applied by ownership, so both commit together. */
function sessionsWithDesktopRelays(
  store: Store,
  capture: RendererShutdownCapture
): { state: WorkspaceSessionState; hostId?: ExecutionHostId; view?: unknown }[] {
  if (!capture.desktopRelays) {
    return capture.sessions.map(({ state, hostId, view }) => ({
      state: windowSaveKeepingRelayOwnership(store.getWorkspaceSession(hostId), state, 'set'),
      hostId,
      view
    }))
  }
  const relaysByHost = new Map(capture.desktopRelays.map((host) => [host.hostId, host]))
  const staged = capture.sessions.map(({ state, hostId, view }) => ({
    hostId,
    view,
    resolved: normalizeExecutionHostId(hostId) ?? LOCAL_EXECUTION_HOST_ID,
    state: windowSaveKeepingRelayOwnership(store.getWorkspaceSession(hostId), state, 'set', {
      relays: 'separate'
    })
  }))
  // No legacy adoption here: the snapshot may move rows the stored partitions still place elsewhere.
  const withRelays: { state: WorkspaceSessionState; hostId?: ExecutionHostId; view?: unknown }[] =
    staged.map(({ state, hostId, resolved, view }) => {
      const relays = relaysByHost.get(resolved)
      const patch = relays && applyDesktopRelayWrite(state, relays, null).patch
      return { state: patch ? { ...state, ...patch } : state, hostId, view }
    })
  const stagedHosts = new Set(staged.map(({ resolved }) => resolved))
  const existing = new Set(store.getWorkspaceSessionHostIds())
  for (const [hostId, relays] of relaysByHost) {
    if (stagedHosts.has(hostId)) {
      continue
    }
    const stored = store.getWorkspaceSession(hostId)
    const { patch } = applyDesktopRelayWrite(stored, relays, null)
    // Never materialize a partition just to record that it holds nothing.
    if (patch && (existing.has(hostId) || patch.remoteSessionIdsByTabId)) {
      withRelays.push({ state: { ...stored, ...patch }, hostId })
    }
  }
  return withRelays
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
      drainToStableGeneration: false,
      skipEntryHashing: true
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
        const sessions = isWslMoveWindowWriteHeld() ? [] : sessionsWithDesktopRelays(store, capture)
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
                      gate.hasSecondaryOrBarrier
                    )
                    rejectedForeign = fenced.rejectedForeignWrite
                    if (fenced.windowViewUpdate && senderWindowKey !== MAIN_WINDOW_KEY) {
                      ownershipFence.updateWindowView(senderWindowKey, fenced.windowViewUpdate)
                    }
                    return fenced.state
                  })()
                : state
            const parsedView = withoutTeammateWindowView(parseWindowViewRecord(view))
            const fencedView = ownershipFence
              ? fenceWindowViewRecord(
                  stored,
                  parsedView,
                  hostId,
                  senderWindowKey,
                  ownershipFence.ownerOf,
                  secondaryClaims,
                  ownershipFence.shareOf,
                  store
                )
              : parsedView
            const staged = ORCA_LAYOUT_OWNER_IS_MAIN
              ? stagedSessionForMain(
                  store,
                  fencedState,
                  hostId,
                  fencedView,
                  quitResumeRecordsFor,
                  reconnectFactsFor
                )
              : { session: fencedState, written: undefined, unchanged: false }
            if (ORCA_LAYOUT_OWNER_IS_MAIN && staged.unchanged) {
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
