import { CheckpointAdmission } from '../checkpointing/daemon-checkpoint-admission'
import { CheckpointNeeds } from '../checkpointing/daemon-checkpoint-needs'
import { CheckpointSessionQueue } from '../checkpointing/daemon-checkpoint-session-queue'
import { DaemonPtyBufferSnapshots } from '../checkpointing/daemon-pty-buffer-snapshots'
import { DaemonPtyCheckpointPersistence } from '../checkpointing/daemon-pty-checkpoint-persistence'
import { DaemonPtyCheckpointScheduler } from '../checkpointing/daemon-pty-checkpoint-scheduler'
import { readDaemonPidRecord } from '../../endpoint/identity/daemon-endpoint-incarnation'
import { HistoryReader } from '../../history/restoration/history-reader'
import { HistoryManager } from '../../history/storage/history-manager'
import { meterDaemonBusyReply } from '../../observability/daemon-busy-reply'
import { DaemonClient } from '../../transport/client/daemon-client'
import { WslPaneBootIdentity } from '../wsl/daemon-wsl-pane-boot-identity'
import { trackDaemonConnectionOrdinal } from './daemon-connection-ordinal'
import type { DaemonPtyAdapterOptions } from './daemon-pty-adapter-options'
import { DaemonPtyClosure } from './daemon-pty-closure'
import { DaemonPtyColdRestores } from './daemon-pty-cold-restores'
import { DaemonPtyConnectionLifecycle } from './daemon-pty-connection-lifecycle'
import { DaemonPtyDaemonRecovery } from './daemon-pty-daemon-recovery'
import { DaemonPtyDaemonRespawn } from './daemon-pty-daemon-respawn'
import { DaemonPtyEventRouting } from './daemon-pty-event-routing'
import { DaemonPtyEventSubscriptions } from './daemon-pty-event-subscriptions'
import { DaemonPtyFocusTracker } from './daemon-pty-focus-tracker'
import { DaemonPtyHistoryLocks } from './daemon-pty-history-locks'
import { DaemonPtyHostQueries } from './daemon-pty-host-queries'
import { DaemonPtyIdentityAudit } from './daemon-pty-identity-audit'
import { DaemonPtyIdleReplacement } from './daemon-pty-idle-replacement'
import { DaemonPtyIdleRetirement } from './daemon-pty-idle-retirement'
import { DaemonPtyLiveSessionAdoption } from './daemon-pty-live-session-adoption'
import { DaemonPtyPendingSpawns } from './daemon-pty-pending-spawns'
import { DaemonPtyPreservedHostLoss } from './daemon-pty-preserved-host-loss'
import { DaemonPtyProcessInspection } from './daemon-pty-process-inspection'
import { DaemonPtyProducers } from './daemon-pty-producers'
import { DaemonPtySessionExits } from './daemon-pty-session-exits'
import { DaemonPtySessionInput } from './daemon-pty-session-input'
import { DaemonPtySessionInventory } from './daemon-pty-session-inventory'
import { DaemonPtySessionProbes } from './daemon-pty-session-probes'
import { DaemonPtySessionShutdown } from './daemon-pty-session-shutdown'
import { DaemonPtySessionSpawn } from './daemon-pty-session-spawn'
import { DaemonPtySessions } from './daemon-pty-sessions'
import { DaemonPtySpawnRequest } from './daemon-pty-spawn-request'
import { DaemonPtySpawnResult } from './daemon-pty-spawn-result'
import { DaemonPtyTeardown } from './daemon-pty-teardown'

/** Builds one adapter's collaborators and hands each only what it needs. */
export function createDaemonPtyAdapterParts(opts: DaemonPtyAdapterOptions) {
  const pidPath = opts.pidPath ?? null
  const runtimeDir = opts.runtimeDir ?? opts.profileScope ?? null
  const pidRecord = readDaemonPidRecord(pidPath)
  const client = new DaemonClient({
    socketPath: opts.socketPath,
    tokenPath: opts.tokenPath,
    protocolVersion: opts.protocolVersion
  })
  meterDaemonBusyReply(client)
  const historyManager = opts.historyPath
    ? new HistoryManager(opts.historyPath, { resizeModel: () => client.getDaemonResizeModel() })
    : null
  const historyReader = opts.historyPath ? new HistoryReader(opts.historyPath) : null

  // Every part's constructor names the few of these it may use.
  const shared = {
    client,
    historyManager,
    historyReader,
    closure: new DaemonPtyClosure(),
    sessions: new DaemonPtySessions(opts.wslBridgeBootIdentity ?? new WslPaneBootIdentity()),
    events: new DaemonPtyEventSubscriptions(),
    focusTracker: new DaemonPtyFocusTracker(),
    producers: new DaemonPtyProducers(client),
    locks: new DaemonPtyHistoryLocks(historyManager !== null),
    needs: new CheckpointNeeds(),
    admission: new CheckpointAdmission(),
    queue: new CheckpointSessionQueue(),
    ensureConnected: (deadlineMs?: number): Promise<void> => connection.ensureConnected(deadlineMs),
    markSessionDirty: (sessionId: string): void => scheduler.markSessionDirty(sessionId)
  }
  const { closure, sessions, events, focusTracker, producers } = shared

  const checkpoints = new DaemonPtyCheckpointPersistence(shared)
  const scheduler = new DaemonPtyCheckpointScheduler({ ...shared, checkpoints })
  const snapshots = new DaemonPtyBufferSnapshots({ ...shared, checkpoints })

  const audit = new DaemonPtyIdentityAudit(
    {
      client,
      pidPath,
      auditContext: {
        protocolGeneration: client.protocolVersion,
        provider: 'local-daemon',
        endpoint: opts.socketPath,
        tokenPath: opts.tokenPath,
        endpointKind: process.platform === 'win32' ? 'windows-named-pipe' : 'unix-socket',
        profileScope: opts.profileScope ?? ''
      },
      onDaemonReplaced: () => {
        probes.forgetRejections()
        input.forgetRejections()
      }
    },
    pidRecord
  )
  const respawn = new DaemonPtyDaemonRespawn(
    { ...shared, audit, stopEventRouting: () => connection.stopEventRouting() },
    opts.respawn ?? null
  )
  const connection = new DaemonPtyConnectionLifecycle({
    ...shared,
    audit,
    respawn,
    scheduler,
    onEvent: (event) => routing.handle(event)
  })
  const recovery = new DaemonPtyDaemonRecovery({
    ...shared,
    respawn,
    endSessionsAsHostLoss: (ids) => exits.endSessionsAsHostLoss(ids)
  })

  const coldRestores = new DaemonPtyColdRestores(shared)
  const exits = new DaemonPtySessionExits({
    ...shared,
    scheduler,
    coldRestores,
    recovery,
    readRunningWslDistros: opts.readRunningWslDistros
  })
  const pendingSpawns = new DaemonPtyPendingSpawns({ ...shared, exits })
  const input = new DaemonPtySessionInput({ ...shared, respawn, recovery })
  const routing = new DaemonPtyEventRouting({ ...shared, pendingSpawns, exits, input })

  const probes = new DaemonPtySessionProbes({
    client,
    isHostProvenGone: () => hostLoss.isProvenGone()
  })
  const hostLoss = new DaemonPtyPreservedHostLoss(
    { ...shared, recovery, probes, audit, exits },
    opts.preservedEndpointLossProbeDelaysMs,
    opts.preservedDaemonExited
  )
  const replacement = new DaemonPtyIdleReplacement({
    ...shared,
    respawn,
    exits,
    runtimeDir,
    packagedAppVersion: opts.packagedAppVersion ?? null
  })
  const retirement = new DaemonPtyIdleRetirement({
    ...shared,
    audit,
    isDisconnecting: () => teardown.isDisconnecting,
    onAccepted: opts.onIdleRetirementAccepted
  })

  const { hasHandedOver } = opts
  const inventory = new DaemonPtySessionInventory({
    ...shared,
    audit,
    respawn,
    hasHandedOver:
      hasHandedOver && (() => hasHandedOver(client, audit.getLastAuthenticatedDaemonIdentity))
  })
  const adoption = new DaemonPtyLiveSessionAdoption(shared)
  const shutdowns = new DaemonPtySessionShutdown(
    {
      ...shared,
      runtimeDir,
      scheduler,
      checkpoints,
      coldRestores,
      recovery,
      adoption,
      isDisconnecting: () => teardown.isDisconnecting
    },
    () => [
      { protocolVersion: client.protocolVersion, listsSession: (id) => probes.listsSession(id) }
    ]
  )
  const requests = new DaemonPtySpawnRequest(shared)
  const spawnParts = { ...shared, recovery, coldRestores, pendingSpawns, requests, snapshots }
  const spawns = new DaemonPtySessionSpawn({
    ...spawnParts,
    pidPath,
    retirement,
    shutdowns,
    respawn,
    replacement,
    probes,
    results: new DaemonPtySpawnResult(spawnParts)
  })

  // Listeners run in the order they are added here.
  trackDaemonConnectionOrdinal(client)
  const stopWatchingConnection = [
    client.connectedListeners.add(() => {
      const identity = client.getDaemonIdentity()
      if (identity) {
        opts.onAuthenticatedIdentity?.(identity)
      }
    }),
    client.onDisconnected(() => {
      sessions.inventory.reset()
      if (!closure.adoptionClosed) {
        recovery.awaitActiveSessions()
      }
      producers.owePausedResumes()
      audit.observeAuditFailure('transport_closed')
    }),
    client.onConnectionClosed(() => focusTracker.reset()),
    () => focusTracker.reset()
  ]
  const stopWatchingRetirement = client.connectedListeners.add(() =>
    retirement.reconcileRetiredAdmission()
  )
  if (respawn.canRespawn) {
    audit.onDaemonIdentityChanged(() => {
      if (recovery.isAwaitingAny) {
        void recovery
          .reconcileReplacementSessions()
          .catch((error: unknown) =>
            console.warn('[daemon] Replacement terminal inventory failed:', error)
          )
      }
    })
  }
  // Added after the listener above, which marks the sessions awaiting recovery first.
  stopWatchingConnection.push(
    client.onDisconnected(() =>
      (respawn.canRespawn ? recovery : hostLoss).recoverAfterEndpointLoss()
    )
  )

  const teardown = new DaemonPtyTeardown({
    ...shared,
    scheduler,
    checkpoints,
    coldRestores,
    recovery,
    respawn,
    replacement,
    audit,
    connection,
    shutdowns,
    stopWatchingRetirement,
    stopWatchingConnection: () => stopWatchingConnection.forEach((stop) => stop()),
    onIdleRetirementAccepted: opts.onIdleRetirementAccepted
  })

  return {
    client,
    historyManager,
    historyReader,
    closure,
    sessions,
    events,
    producers,
    snapshots,
    audit,
    connection,
    coldRestores,
    input,
    probes,
    replacement,
    retirement,
    inventory,
    adoption,
    exits,
    shutdowns,
    spawns,
    teardown,
    inspection: new DaemonPtyProcessInspection(client),
    queries: new DaemonPtyHostQueries(shared)
  }
}
