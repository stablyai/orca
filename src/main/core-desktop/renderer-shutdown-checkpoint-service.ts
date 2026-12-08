import type { WorkspaceShareLookup } from '../runtime/window-ownership/window-view-split-fence'
import {
  LOCAL_EXECUTION_HOST_ID,
  normalizeExecutionHostId,
  type ExecutionHostId
} from '../../shared/execution-host/execution-host'
import { recordSessionWriteTrace } from '../ipc/session-write-trace'
import type { WindowWriteAttribution } from '../observability/window-write-attribution'
import type { SleepingAgentSessionRecord } from '../../shared/agent-session/lifecycle/agent-session-resume'
import { applyCommandToSession } from '../persistence/terminal-topology/pane-admission/terminal-pane-admission'
import type { PersistedUIState } from '../../shared/orca-profiles/persisted-ui-state-types'
import type { WorkspaceSessionState } from '../../shared/workspace-session/workspace-session-state-types'
import type { Store } from '../persistence/loading-store/store'
import { isFrozenOrcadSourceSessionPartition } from '../persistence/migrating-orcad-catalog/source/catalog/orcad-source-visibility'
import { isWslMoveWindowWriteHeld } from '../persistence/moving-wsl-projects/quiescence/wsl-move-window-write-hold'
import {
  windowViewSaveForMainWithScope,
  type ReconnectFactsFor
} from '../persistence/window-save-view'
import type { WrittenWorkspaceScope } from '../persistence/loading-store/workspace-sessions/workspace-session-write-listeners'
import {
  parseWindowViewRecord,
  type WindowViewRecord
} from '../../shared/workspace-layout/persistence/window-view-record'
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

export type QuitResumeRecordsFor = (session: WorkspaceSessionState) => SleepingAgentSessionRecord[]

/** Matches the will-quit teardown budget so a stalled disk can't strand a restart. */
export const SHUTDOWN_CHECKPOINT_FLUSH_DEADLINE_MS = 20_000

/** Apply only captured resume-record changes to existing panes so later wakes remain intact. */
function withQuitSleepRecords(
  hostId: string | undefined,
  session: WorkspaceSessionState,
  records: readonly SleepingAgentSessionRecord[]
): WorkspaceSessionState {
  const byWorkspace = Map.groupBy(records, (record) => record.worktreeId)
  let current = session
  for (const [workspace, workspaceRecords] of byWorkspace) {
    const change = applyCommandToSession(
      normalizeExecutionHostId(hostId) ?? LOCAL_EXECUTION_HOST_ID,
      current,
      {
        type: 'sleep',
        workspace,
        paneKeys: workspaceRecords.map((record) => record.paneKey),
        records: workspaceRecords,
        recordOnly: true
      }
    )
    current = change.session ?? current
  }
  return current
}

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
  const flush = store
    .flushPendingOrThrowAsync({ signal: controller.signal, drainToStableGeneration: false })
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

/** Keep main's layout, write the window's view record (scrollback included) and apply main's quit capture. */
function stagedSessionForMain(
  store: Store,
  state: WorkspaceSessionState,
  hostId: ExecutionHostId | undefined,
  view: WindowViewRecord | undefined,
  quitResumeRecordsFor: QuitResumeRecordsFor,
  reconnectFactsFor: ReconnectFactsFor | undefined
): { session: WorkspaceSessionState; written?: WrittenWorkspaceScope } {
  const session = store.getWorkspaceSession(hostId)
  const quitRecords = quitResumeRecordsFor(session)
  const stored =
    quitRecords.length > 0 ? withQuitSleepRecords(hostId, session, quitRecords) : session
  const result = windowViewSaveForMainWithScope(stored, state, hostId, view, reconnectFactsFor)
  if (quitRecords.length > 0 && result.written) {
    const workspaces = new Set(result.written.workspaces)
    for (const record of quitRecords) {
      workspaces.add(record.worktreeId)
    }
    return { session: result.session, written: { ...result.written, workspaces } }
  }
  return result
}

function sameShallowSession(left: WorkspaceSessionState, right: WorkspaceSessionState): boolean {
  if (left === right) {
    return true
  }
  const leftRec: Record<string, unknown> = left
  const rightRec: Record<string, unknown> = right
  const leftKeys = Object.keys(leftRec)
  const rightKeys = Object.keys(rightRec)
  if (leftKeys.length !== rightKeys.length) {
    return false
  }
  for (const key of leftKeys) {
    if (!Object.hasOwn(rightRec, key) || leftRec[key] !== rightRec[key]) {
      return false
    }
  }
  return true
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
        for (const { state: windowState, hostId, view } of sessions) {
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
                  ownershipFence.shareOf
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
              : { session: fencedState }
            if (!ORCA_LAYOUT_OWNER_IS_MAIN || !sameShallowSession(stored, staged.session)) {
              store.stageWorkspaceSessionBeforeUnload(staged.session, hostId, staged.written)
            }
            recordSessionWriteTrace({
              op: 'shutdown-stage',
              hostId,
              outcome: 'applied',
              sender: attribution,
              rejectedForeign
            })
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
      return { staged: { ok: true }, durable: flushStagedStateWithDeadline(store) }
    }
  }
}
