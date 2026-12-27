import type { PreloadApi } from '../../../../../preload/api-types'
import { EMPTY_PTY_MAIN_DELIVERY_DIAGNOSTICS } from '../../../../../shared/terminal/pty/diagnostics/pty-delivery-diagnostics'
import type {
  SshConnectionState,
  SshTarget
} from '../../../../../shared/remote-runtime/ssh/ssh-types'
import { translate } from '@/i18n/i18n'
import { callRuntimeResult } from '../../runtime/client/web-runtime-calls'
import { requireActiveEnvironmentOrNull } from '../../runtime/client/web-runtime-session'
import { noopUnsubscribe } from '../web-storage'

export function createPtyApi(): NonNullable<Partial<PreloadApi>['pty']> {
  return {
    spawn: () => Promise.reject(new Error('Local PTYs are unavailable in the web client.')),
    attachPane: () => Promise.reject(new Error('Local PTYs are unavailable in the web client.')),
    write: () => {},
    writeAccepted: () => Promise.resolve(false),
    resize: () => {},
    claimViewport: () => {},
    // Web clients have no local PTYs; runtime attention arrives through terminal.list.
    getTerminalAttention: () => Promise.resolve({}),
    reportGeometry: () => {},
    signal: () => {},
    // Web panes clear the host buffer via the terminal.clearBuffer runtime RPC.
    clearBuffer: () => {},
    // Likewise terminal.resetInputModes.
    resetInputModes: () => {},
    kill: async () => false as const,
    sleepAdmitted: () => Promise.resolve({ admitted: true, terminalHandle: null }),
    killFenced: () => Promise.resolve({ outcome: 'refused', reason: 'unsupported' }),
    ackColdRestore: () => {},
    // Web panes never transit main's hidden-delivery gate, so there is no drop latch.
    ackHiddenOutputRestoreApplied: () => {},
    ackData: () => {},
    onDeliveryResyncRequest: () => noopUnsubscribe,
    respondDeliveryResync: () => {},
    // Why: web terminals bypass main's delivery gate; a zero-in-flight reply keeps the watchdog idle.
    reportRendererDeliveryState: () =>
      Promise.resolve({ inFlightTotalChars: 0, inFlightPtyCount: 0, msSinceLastAck: null }),
    getPtyDataListenerCount: () => 0,
    rendererDispatcherReady: () => {},
    setActiveRendererPty: () => {},
    setRendererPtyVisible: () => {},
    setHiddenRendererPty: () => {},
    setPtyDeliveryInterest: () => {},
    // Why: remote-runtime PTYs are never hidden-gate markable, so there's no main-side responder to feed.
    publishTerminalViewAttributes: () => {},
    hasChildProcesses: () => Promise.resolve(false),
    getForegroundProcess: () => Promise.resolve(null),
    inspectProcess: () => Promise.reject(new Error('terminal_liveness_unavailable')),
    cancelRunningWorkCheck: () => {},
    // Why: paired web panes cannot provide a local post-boundary process scan.
    confirmForegroundProcess: () => Promise.resolve(null),
    confirmMouseTrackingStale: () => Promise.resolve(false),
    // Why: a paired client's terminals belong to the host, whose Codex settings this client does not own.
    isCodexOnSharedServer: () => Promise.resolve({ joined: false }),
    disableCodexSharedServerAutoStart: () => Promise.resolve(false),
    stopCodexSharedServer: () => Promise.resolve(false),
    openedBeforeClaudeAccounts: () => Promise.resolve(false),
    claudeDiffPanelMayAutoOpen: () => Promise.resolve(false),
    // Why: the paired host owns its daemons; this client has none to stop.
    readNewerDaemonHeldScreen: () => Promise.resolve(null),
    reopenNewerDaemonTerminals: () => Promise.resolve({ reopened: false }),
    getCwd: () => Promise.resolve('~'),
    getSize: () => Promise.resolve(null),
    listSessions: () => Promise.resolve([]),
    getAuthoritativeBufferSnapshotCapabilities: (ids) =>
      Promise.resolve(ids.map((id) => ({ id, authoritative: false }))),
    hasPty: () => Promise.resolve(null),
    // Why: no local main owns a paired client's session, so the move stays in this window.
    moveLeafToNewTab: () => Promise.resolve({ status: 'not_held' }),
    getMainBufferSnapshot: () => Promise.resolve(null),
    getPlaceholderImages: () => Promise.resolve([]),
    // Why: remote-runtime PTYs skip local main (no side-effect source); renderer byte parsing stays authoritative.
    onSideEffect: () => noopUnsubscribe,
    getSideEffectSnapshot: () => Promise.resolve(null),
    getRendererDeliveryDebugSnapshot: () =>
      Promise.resolve({
        pendingPtyCount: 0,
        pendingChars: 0,
        maxPendingCharsByPty: 0,
        rendererInFlightPtyCount: 0,
        rendererInFlightChars: 0,
        maxRendererInFlightCharsByPty: 0,
        activeRendererPtyCount: 0,
        flushScheduled: false,
        peakPendingChars: 0,
        peakMaxPendingCharsByPty: 0,
        peakRendererInFlightChars: 0,
        peakMaxRendererInFlightCharsByPty: 0,
        ackGatedFlushSkipCount: 0,
        hiddenDeliveryGatedPtyCount: 0,
        hiddenDeliveryGatedVisiblePtyCount: 0,
        hiddenDeliveryGatedActivePtyCount: 0,
        deliveryInterestPtyCount: 0,
        hiddenDeliveryDroppedChars: 0,
        hiddenDeliveryDroppedChunks: 0,
        pendingDroppedChars: 0,
        diagnostics: EMPTY_PTY_MAIN_DELIVERY_DIAGNOSTICS,
        rendererLifecycleResetCount: 0,
        lastLifecycleResetClearedChars: 0,
        rendererPtyDispatcherReady: false,
        rendererDispatcherReadyForcedCount: 0
      }),
    resetRendererDeliveryDebug: () => Promise.resolve(),
    onData: () => noopUnsubscribe,
    onReplay: () => noopUnsubscribe,
    onModelRestoreNeeded: () => noopUnsubscribe,
    onHiddenOutputActivity: () => noopUnsubscribe,
    onExit: () => noopUnsubscribe,
    onSpawned: () => noopUnsubscribe,
    onSerializeBufferRequest: () => noopUnsubscribe,
    onClearBufferRequest: () => noopUnsubscribe,
    onResetInputModesRequest: () => noopUnsubscribe,
    sendSerializedBuffer: () => {},
    declarePendingPaneSerializer: () => Promise.resolve(0),
    settlePaneSerializer: () => Promise.resolve(),
    clearPendingPaneSerializer: () => Promise.resolve(),
    reportRendererSerializerReady: () => Promise.resolve(),
    management: {
      asyncIoHealth: () => Promise.resolve({ state: 'unsupported' as const }),
      // Why: the host's terminal startup state is not reachable from a web client.
      startupFallback: () => Promise.resolve({ freshTerminalsInProcess: false }),
      listSessions: () => Promise.resolve({ sessions: [], degraded: false, olderHosts: [] }),
      killAll: () => Promise.resolve({ killedCount: 0, remainingCount: 0, killedSessionIds: [] }),
      killOne: () => Promise.resolve({ success: false }),
      killOlderHostSessions: () => Promise.resolve({ killedCount: 0, remainingCount: 0 }),
      restart: () => Promise.resolve({ success: false, reason: 'failed' }),
      // Why: web clients can't inspect the host daemon's pid record; 'unknown' keeps the banner hidden.
      macTccAttribution: () =>
        Promise.resolve({ health: 'unknown' as const, folderAccessMismatch: null }),
      // Why: the TCC row belongs to the host's app bundle, which a web client cannot reach.
      resetFolderAccess: () => Promise.resolve({ outcome: 'unsupported' as const }),
      // Why: the host daemon's /proc evidence is not reachable from a web client.
      severedDaemon: () => Promise.resolve({ severed: null }),
      restartSeveredDaemon: () =>
        Promise.resolve({ status: 'refused' as const, reason: 'not-severed' as const })
    }
  }
}

export function createSshApi(): NonNullable<Partial<PreloadApi>['ssh']> {
  return {
    // Paired host owns SSH; route state/reconnect through runtime RPC, leaving target management to desktop (STA-1468).
    listTargets: async () => {
      if (!requireActiveEnvironmentOrNull()) {
        return []
      }
      const { targets } = await callRuntimeResult<{ targets: SshTarget[] }>(
        'ssh.listTargetSummaries'
      )
      return targets
    },
    listRemovedTargetLabels: async () => {
      if (!requireActiveEnvironmentOrNull()) {
        return {}
      }
      const { labels } = await callRuntimeResult<{ labels: Record<string, string> }>(
        'ssh.listRemovedTargetLabels'
      )
      return labels
    },
    addTarget: () =>
      Promise.reject(new Error('SSH target management is unavailable in the web client.')),
    updateTarget: () =>
      Promise.reject(new Error('SSH target management is unavailable in the web client.')),
    removeTarget: () => Promise.resolve(),
    // Refuses, so the web client never forgets workspaces for a removal it cannot make.
    removeTargetWithProjects: () =>
      Promise.reject(new Error('SSH target management is unavailable in the web client.')),
    checkRemoveTarget: () =>
      Promise.reject(new Error('SSH target management is unavailable in the web client.')),
    importConfig: () => Promise.resolve({ targets: [], repoReadoptions: [] }),
    listConfigHosts: () =>
      Promise.resolve({
        hosts: [],
        totalHostCount: 0,
        newHostCount: 0,
        matchCount: 0,
        hasMore: false
      }),
    resolveConfigHost: () => Promise.resolve(null),
    connect: async (args) => {
      const { state } = await callRuntimeResult<{ state: SshConnectionState | null }>(
        'ssh.connect',
        { targetId: args.targetId, automatic: args.automatic }
      )
      return state
    },
    disconnect: () => Promise.resolve(),
    getState: async (args) => {
      if (!requireActiveEnvironmentOrNull()) {
        return null
      }
      const { state } = await callRuntimeResult<{ state: SshConnectionState | null }>(
        'ssh.getState',
        { targetId: args.targetId }
      )
      return state
    },
    needsPassphrasePrompt: () => Promise.resolve(false),
    testConnection: () =>
      Promise.resolve({
        success: false,
        error: translate('auto.web.web.preload.api.31bfe8ae1a', 'Unavailable in the web client.')
      }),
    onStateChanged: () => noopUnsubscribe,
    onTargetRemoved: () => noopUnsubscribe,
    addPortForward: () =>
      Promise.reject(new Error('SSH port forwarding is unavailable in the web client.')),
    updatePortForward: () =>
      Promise.reject(new Error('SSH port forwarding is unavailable in the web client.')),
    // Explicit undefined keeps the web fallback proxy from claiming a browser can forward ports.
    ensurePortForward: undefined,
    removePortForward: () => Promise.resolve(null),
    listPortForwards: () => Promise.resolve([]),
    listUnrestoredPortForwards: () => Promise.resolve([]),
    removeSavedPortForward: () => Promise.resolve(),
    listDetectedPorts: () => Promise.resolve([]),
    onPortForwardsChanged: () => noopUnsubscribe,
    onDetectedPortsChanged: () => noopUnsubscribe,
    browseDir: () => Promise.resolve({ entries: [], resolvedPath: '', pathFlavor: 'posix' }),
    onCredentialRequest: () => noopUnsubscribe,
    onCredentialResolved: () => noopUnsubscribe,
    submitCredential: () => Promise.resolve()
  }
}
