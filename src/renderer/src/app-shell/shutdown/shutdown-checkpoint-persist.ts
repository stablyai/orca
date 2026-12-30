import type { PersistedUIState } from '#shared/orca-profiles/persisted-ui-state-types'
import { formatShutdownCheckpointFailureReason } from '#shared/app-lifecycle/shutdown/renderer-shutdown-events'
import {
  collectPureClientOverlayUnloadPatches,
  type PureClientOverlayUnloadEntry
} from '@/runtime/workspace-layout/server/pure-client-overlay-flush'
import type { WorkspaceSessionHostSnapshot } from '../../lib/workspace/persistence/workspace-session-host-persistence'
import { recordRendererCrashBreadcrumb } from '../../diagnostics/crash-reporting/crash-breadcrumb-recorder'

export type ShutdownCheckpointStageArgs = {
  sessions: WorkspaceSessionHostSnapshot[]
  ui: Partial<PersistedUIState>
  pureClientOverlays?: readonly PureClientOverlayUnloadEntry[]
}

export type ShutdownCheckpointPersistDeps = {
  shouldCaptureSession: () => boolean
  /** Per-pane failures are already swallowed inside the capture loop. */
  captureTerminalBuffers: () => void
  captureSleepingAgentSessions: () => void
  buildSessionSnapshots: () => WorkspaceSessionHostSnapshot[]
  buildUiPatch: () => Partial<PersistedUIState>
  hasDirtyOpenFiles: () => boolean
  /** Allow durable-session fallback during intentional restart or app quit/close, subject to draft protection. */
  isDegradableShutdownInProgress: () => boolean
  stageBeforeUnloadSync: (args: ShutdownCheckpointStageArgs) => void
  collectPureClientOverlays?: () => {
    readonly entries: readonly PureClientOverlayUnloadEntry[]
    readonly rollback: () => void
  }
}

export type ShutdownCheckpointPersist = {
  run: () => void
  rollbackOverlays: () => void
  abandonAttempt: () => void
}

/** Capture renderer state and stage it through one main call. Preserve attempt state so full-stage failure blocks once before eligible fallback; abandonAttempt resets it after canceled shutdown. */
export function createShutdownCheckpointPersist(
  deps: ShutdownCheckpointPersistDeps
): ShutdownCheckpointPersist {
  let fullStagingFailedOnPriorAttempt = false
  let pendingOverlayRollback: (() => void) | null = null
  const run = (): void => {
    pendingOverlayRollback = null
    const shouldCaptureSession = deps.shouldCaptureSession()
    if (shouldCaptureSession) {
      deps.captureTerminalBuffers()
      try {
        deps.captureSleepingAgentSessions()
      } catch (error) {
        // Continue with weaker live-origin records when quit capture fails; blocking stranded updates and forced quits lost more state (STA-5505).
        console.error('[app] Sleeping-agent quit capture failed; continuing checkpoint', error)
        recordRendererCrashBreadcrumb('renderer_shutdown_sleeping_capture_failed', {
          message: formatShutdownCheckpointFailureReason(error)
        })
      }
    }
    // Dirty drafts exist only in the full snapshot and must never be traded for an update.
    const canDegradeToDurableSession = (): boolean =>
      deps.isDegradableShutdownInProgress() && !deps.hasDirtyOpenFiles()
    const overlayUnload = shouldCaptureSession
      ? (deps.collectPureClientOverlays ?? collectPureClientOverlayUnloadPatches)()
      : { entries: [] as const, rollback: () => {} }
    const withOverlays = (
      sessions: WorkspaceSessionHostSnapshot[],
      ui: Partial<PersistedUIState>
    ): ShutdownCheckpointStageArgs =>
      overlayUnload.entries.length > 0
        ? { sessions, ui, pureClientOverlays: overlayUnload.entries }
        : { sessions, ui }
    let sessionSnapshots: WorkspaceSessionHostSnapshot[] = []
    let degraded = false
    try {
      sessionSnapshots = shouldCaptureSession ? deps.buildSessionSnapshots() : []
    } catch (error) {
      if (!canDegradeToDurableSession()) {
        overlayUnload.rollback()
        throw error
      }
      console.error('[app] Full renderer session snapshot failed; using durable session', error)
      degraded = true
    }
    try {
      deps.stageBeforeUnloadSync(
        withOverlays(degraded ? [] : sessionSnapshots, deps.buildUiPatch())
      )
    } catch (error) {
      // A durable-only stage has nothing safer left to fall back to.
      if (degraded) {
        overlayUnload.rollback()
        throw error
      }
      // Retry once before degrading to preserve fresh scrollback on transient failure. Only eligible shutdowns arm fallback; unrelated unloads cannot consume a later restart’s retry.
      const keepBlocking = !fullStagingFailedOnPriorAttempt || !canDegradeToDurableSession()
      if (canDegradeToDurableSession()) {
        fullStagingFailedOnPriorAttempt = true
      }
      if (keepBlocking) {
        overlayUnload.rollback()
        throw error
      }
      console.error(
        '[app] Staging the full renderer session failed again; using durable session',
        error
      )
      try {
        deps.stageBeforeUnloadSync(withOverlays([], deps.buildUiPatch()))
      } catch (fallbackError) {
        overlayUnload.rollback()
        throw fallbackError
      }
    }
    fullStagingFailedOnPriorAttempt = false
    pendingOverlayRollback = overlayUnload.entries.length > 0 ? overlayUnload.rollback : null
  }
  const rollbackOverlays = (): void => {
    pendingOverlayRollback?.()
    pendingOverlayRollback = null
  }
  return {
    run,
    rollbackOverlays,
    abandonAttempt: () => {
      fullStagingFailedOnPriorAttempt = false
      rollbackOverlays()
    }
  }
}
