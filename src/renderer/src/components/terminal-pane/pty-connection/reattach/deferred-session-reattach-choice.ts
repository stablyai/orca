import { isRemoteRuntimePtyId } from '../../../../../../shared/remote-runtime/remote-runtime-pty-id'
import { scheduleRuntimeGraphSync } from '@/runtime/sync-runtime-graph/graph-sync-scheduler'
import { useAppStore } from '@/store/index'
import { isWebTerminalSurfaceTabId } from '../../../../../../shared/workspace-layout/terminal-surface-id'

import { pendingSpawnByPaneKey, pendingSpawnGenerationByPaneKey } from '../spawn/pending-pane-spawn'
import { recordPtyConnectDiagnostic } from '../instrumentation/pty-connect-diagnostics'
import { canRestorePairedParkedTerminal } from './paired-parked-terminal-restore'
import { isPtySessionIdOwnedByWorktree as isSessionOwnedByWorktree } from '../../../../../../shared/terminal/pty/lifecycle/pty-session-id-format'
import { errorMessage } from '../../../../../../shared/errors/error-message'
import {
  startDeferredSessionReattachUnlessHiddenAgentResume,
  type HiddenAgentResumeDeferralSession
} from '../spawn/hidden-agent-resume-deferral'

import { isPureClientPairedPane, mainStartsLocalPane } from '../spawn/main-starts-pane'
import { startPaneThroughMainThenAttach } from '../spawn/main-pane-start-request'
import { attachMainStartedPane, type MainPaneAttachSession } from '../attach/main-pane-attach'
import { passiveFreshStartOptions } from '../spawn/wsl-distro-stopped-hold-pane'
import { wasRefusedOffline } from '../spawn/offline-refused-start'
import type { ConnectPanePtySession } from '../connect-pane-pty-session'
import type { PaneSessionBase, PanePtyIdentity } from '../pane-session-field-groups'
import type { FreshSpawnOptions } from '../startup/fresh-spawn-types'
import { isLaunchSessionPane } from '@/lib/workspace/persistence/launch-session-panes'

export type ExistingLivePtySession = PaneSessionBase &
  PanePtyIdentity &
  Pick<
    ConnectPanePtySession,
    | 'clearPaneMode2031State'
    | 'clearHiddenOutputRestoreState'
    | 'captureTransportOutputCallbacks'
    | 'reportError'
    | 'startFreshSpawn'
  >

export function attachExistingLivePanePty(
  session: ExistingLivePtySession,
  attachPtyId: string,
  registerSerializer: boolean
): void {
  recordPtyConnectDiagnostic(`pane=${session.pane.id} -> ATTACH detached=${attachPtyId}`)
  // Report synchronous attach failure and clear its stale binding before fresh spawn, or every remount retries the dead ID.
  try {
    session.clearPaneMode2031State()
    session.clearHiddenOutputRestoreState()
    const outputCallbacks = session.captureTransportOutputCallbacks(session.reportError, null)
    session.transport.attach({
      existingPtyId: attachPtyId,
      cols: session.pane.terminal.cols,
      rows: session.pane.terminal.rows,
      callbacks: outputCallbacks.callbacks
    })
    const attachedPtyId = session.transport.getPtyId() ?? attachPtyId
    session.bindActivePanePty(attachedPtyId, {
      updateTabPtyId: 'if-missing',
      sampleVisibleForegroundAgent: true
    })
    if (registerSerializer || isRemoteRuntimePtyId(attachedPtyId)) {
      session.registerPaneSerializerFor(attachedPtyId)
    }
  } catch (err) {
    session.reportError(errorMessage(err))
    session.deps.clearTabPtyId(session.deps.tabId, attachPtyId)
    session.startFreshSpawn()
  }
}

export type DeferredSessionReattachChoiceSession = HiddenAgentResumeDeferralSession &
  ExistingLivePtySession &
  MainPaneAttachSession &
  Pick<
    ConnectPanePtySession,
    | 'waitingForLocalPtyId'
    | 'hadExistingPaneTransportAtConnect'
    | 'syncPanePtyLayoutBinding'
    | 'mountFollowsTerminalPark'
    | 'tabGeneration'
    | 'unservedSshTargetId'
    | 'legacyRelayBridgePtyId'
  >

export function runDeferredSessionReattachChoice(
  session: DeferredSessionReattachChoiceSession
): void {
  // An explicit replacement owns its startup; saved recovery state must not substitute another agent.
  if (session.pendingReplacedPtyId || session.deps.restartsPane) {
    // A dead pane has no PTY to replace, but its Restart still owns deferred retries.
    session.userRestart = true
    session.deps.restartsPane = undefined
    session.startFreshSpawn()
    return
  }
  // Why: re-read session IDs here rather than at connect scheduling — cleanup during the caller's one-frame gap could otherwise reattach a dead session.
  const restoredPtyId =
    session.deps.restoredLeafId && session.deps.restoredPtyIdByLeafId
      ? (session.deps.restoredPtyIdByLeafId[session.deps.restoredLeafId] ?? null)
      : null
  const storeSnapshot = useAppStore.getState()
  const existingPtyId = storeSnapshot.tabsByWorktree[session.deps.worktreeId]?.find(
    (t) => t.id === session.deps.tabId
  )?.ptyId
  // Why: the host owns a mirrored tab's agent liveness and answers it at connect; a client note must not divert its start.
  const resumesFromSleepingNote =
    !isWebTerminalSurfaceTabId(session.deps.tabId) &&
    Boolean(session.getSleepingRecordForPane(storeSnapshot))

  // Why: the tab-level fallback must not steal a PTY a setup sibling already published while the main pane waited for split geometry.
  const tabFallbackPtyId =
    existingPtyId &&
    !Array.from(session.deps.paneTransportsRef.current.entries()).some(
      ([candidatePaneId, candidateTransport]) =>
        candidatePaneId !== session.pane.id && candidateTransport.getPtyId() === existingPtyId
    )
      ? existingPtyId
      : null

  const restoredSessionId = restoredPtyId ?? null
  // Only a saved leaf, sleep note or launch-session pane proves a restore; a new tab or split is the user's act (#35813).
  const restoredStartOptions = (start?: () => Promise<unknown>): FreshSpawnOptions =>
    restoredPtyId !== null ||
    resumesFromSleepingNote ||
    isLaunchSessionPane(session.cacheKey) ||
    wasRefusedOffline(session.cacheKey)
      ? passiveFreshStartOptions(session, start)
      : {}
  const sleptRemoteRuntimeSessionId =
    restoredSessionId && isRemoteRuntimePtyId(restoredSessionId) && resumesFromSleepingNote
      ? restoredSessionId
      : null
  const detachedLivePtyId =
    tabFallbackPtyId && !session.hadExistingPaneTransportAtConnect && !sleptRemoteRuntimeSessionId
      ? restoredSessionId
        ? restoredSessionId === tabFallbackPtyId
          ? restoredSessionId
          : null
        : tabFallbackPtyId
      : null
  const detachedRemoteLeafPtyId =
    restoredSessionId && isRemoteRuntimePtyId(restoredSessionId) && !resumesFromSleepingNote
      ? restoredSessionId
      : null
  const candidateReattachSessionId =
    restoredSessionId && restoredSessionId !== detachedLivePtyId
      ? restoredSessionId
      : detachedLivePtyId
  const runtimeHostPtyWakeHint =
    session.runtimeEnvironmentId &&
    candidateReattachSessionId &&
    !isRemoteRuntimePtyId(candidateReattachSessionId)
      ? candidateReattachSessionId
      : null
  const sleptRemoteColdRestoreStartup = sleptRemoteRuntimeSessionId
    ? session.buildColdRestoreAgentResumeStartup()
    : null
  if (sleptRemoteRuntimeSessionId) {
    session.syncPanePtyLayoutBinding(null)
    session.deps.clearTabPtyId(session.deps.tabId, sleptRemoteRuntimeSessionId)
  }
  // Reject stale cross-worktree PTY mappings after daemon restore so replay cannot paint another workspace’s terminal.
  const pairedParkedReattachSessionId =
    session.mountFollowsTerminalPark &&
    candidateReattachSessionId &&
    isRemoteRuntimePtyId(candidateReattachSessionId) &&
    canRestorePairedParkedTerminal(candidateReattachSessionId)
      ? candidateReattachSessionId
      : null
  const deferredReattachSessionId =
    runtimeHostPtyWakeHint ??
    pairedParkedReattachSessionId ??
    (candidateReattachSessionId &&
    !isRemoteRuntimePtyId(candidateReattachSessionId) &&
    isSessionOwnedByWorktree(candidateReattachSessionId, session.deps.worktreeId)
      ? candidateReattachSessionId
      : null)
  const detachedPtyId = detachedRemoteLeafPtyId ?? detachedLivePtyId
  recordPtyConnectDiagnostic(
    `pane=${session.pane.id} tab=${session.deps.tabId} restored=${restoredPtyId} existing=${existingPtyId} detached=${detachedPtyId} reattach=${deferredReattachSessionId} hasTransport=${session.hadExistingPaneTransportAtConnect} pendingKey=${session.pendingSpawnKey}`
  )

  if (storeSnapshot.terminalPaneStartsByPaneKey[session.cacheKey]?.status === 'exited') {
    return
  }
  if (deferredReattachSessionId) {
    if (
      !session.runtimeEnvironmentId &&
      !session.unservedSshTargetId &&
      window.api.pty.holdReconnectInput
    ) {
      session.waitingForLocalPtyId = deferredReattachSessionId
    }
    startDeferredSessionReattachUnlessHiddenAgentResume(session, deferredReattachSessionId)
  } else if (detachedPtyId) {
    // Attach the exact mirrored-leaf PTY; it should not spawn a replacement host tab.
    attachExistingLivePanePty(session, detachedPtyId, false)
  } else {
    const pendingSpawn = pendingSpawnByPaneKey.get(session.pendingSpawnKey)
    if (pendingSpawn) {
      const pendingGeneration = pendingSpawnGenerationByPaneKey.get(session.pendingSpawnKey)
      if (pendingGeneration !== undefined && pendingGeneration !== session.tabGeneration) {
        recordPtyConnectDiagnostic(`pane=${session.pane.id} -> STALE PENDING SPAWN`)
        session.startFreshSpawn(undefined, restoredStartOptions())
        scheduleRuntimeGraphSync()
        return
      }
      recordPtyConnectDiagnostic(`pane=${session.pane.id} -> PENDING SPAWN`)
      void pendingSpawn
        .then((spawnedPtyId) => {
          if (session.disposed) {
            return
          }
          if (session.transport.getPtyId()) {
            return
          }
          if (!spawnedPtyId) {
            // StrictMode remount must respawn after an empty completed spawn promise instead of attaching to a dead surface.
            if (!isWebTerminalSurfaceTabId(session.deps.tabId)) {
              console.warn(
                `Pending PTY spawn for tab ${session.deps.tabId} resolved without a PTY id, retrying fresh spawn`
              )
            }
            if (sleptRemoteColdRestoreStartup || resumesFromSleepingNote) {
              const startup = sleptRemoteColdRestoreStartup ?? undefined
              session.startFreshColdRestoreAgentResume(
                startup,
                restoredStartOptions(() => session.startFreshColdRestoreAgentResume(startup))
              )
            } else {
              session.startFreshSpawn(undefined, restoredStartOptions())
            }
            return
          }
          session.clearPaneMode2031State()
          session.clearHiddenOutputRestoreState()
          const outputCallbacks = session.captureTransportOutputCallbacks(session.reportError, null)
          session.transport.attach({
            existingPtyId: spawnedPtyId,
            cols: session.pane.terminal.cols,
            rows: session.pane.terminal.rows,
            callbacks: outputCallbacks.callbacks
          })
          const attachedPtyId = session.transport.getPtyId() ?? spawnedPtyId
          // Why: this reuses a PTY spawned by an earlier mount, so no later spawn event will bind this remounted pane's DOM/container.
          session.bindActivePanePty(attachedPtyId, {
            updateTabPtyId: 'if-missing',
            sampleVisibleForegroundAgent: true
          })
        })
        .catch((err) => {
          session.reportError(errorMessage(err))
        })
    } else if (sleptRemoteColdRestoreStartup || resumesFromSleepingNote) {
      recordPtyConnectDiagnostic(`pane=${session.pane.id} -> FRESH SPAWN`)
      const startup = sleptRemoteColdRestoreStartup ?? undefined
      session.startFreshColdRestoreAgentResume(
        startup,
        restoredStartOptions(() => session.startFreshColdRestoreAgentResume(startup))
      )
    } else if (mainStartsLocalPane(session)) {
      // An unbound pane main holds (restored, reloaded, main's first tab): main starts it.
      attachMainStartedPane(session)
    } else if (isPureClientPairedPane(session)) {
      // Unbound server pane (e.g. dead persisted PTY after server reboot): ask server main to start it;
      // falls back to startFreshSpawn when the tab is a local placeholder not yet held by the server.
      void startPaneThroughMainThenAttach(session, () => session.startFreshSpawn())
    } else {
      recordPtyConnectDiagnostic(`pane=${session.pane.id} -> FRESH SPAWN`)
      session.startFreshSpawn(undefined, restoredStartOptions())
    }
  }
  scheduleRuntimeGraphSync()
}
