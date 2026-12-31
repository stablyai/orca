import { createAdaptorServer } from '@hono/node-server'
import {
  cellPlacementCeiling,
  RELAY_ADMISSION_BUDGETS
} from '@orca-cloud/relay-contract/admission-budgets'
import { RELAY_DEFAULT_REGION } from '@orca-cloud/relay-contract/relay-regions'
import { randomUUID } from 'node:crypto'
import { performance } from 'node:perf_hooks'
import { createRelayApp } from './app.js'
import { AssignmentLeaseShadow } from './assignment/assignment-lease-shadow.js'
import { RelayAssignmentStore } from './assignment/assignment-store.js'
import { startDirectorReservePlacement } from './assignment/reserve-placement/director-reserve-placement.js'
import { PlacementLoadBand } from './assignment/reserve-placement/placement-load-band.js'
import { createRelayTokenVerifier } from './authentication/relay-token-verifier.js'
import { createStaleIfErrorJWKSet } from './authentication/stale-if-error-jwks.js'
import type { CellFlags } from './cell/control-flags/cell-flags.js'
import type { AppliedControlFlags } from './cell/control-flags/relay-control-flag-channel.js'
import {
  cellReserveAdmission,
  createCellReserveMode,
  startCellReserveModeWatch
} from './cell/reservations/cell-reserve-mode.js'
import { ShadowDirectoryCompare } from './cell/seats/shadow-directory-compare.js'
import { type ShadowSeatPoller, startShadowSeatPoller } from './cell/seats/shadow-seat-poller.js'
import type { RelayConfig } from './config.js'
import { HostSessionRegistry } from './connections/host-session-registry.js'
import { RelayConnectionLedger } from './connections/relay-connection-ledger.js'
import { ProcessQueuedByteBudget } from './connections/splice-forwarder.js'
import { attachRelayUpgrades } from './connections/upgrades/relay-upgrades.js'
import { UpgradeAdmission } from './connections/upgrades/upgrade-admission.js'
import { RelayCredentialStore } from './credentials/credential-store.js'
import type { RelayDatabase } from './database/database.js'
import {
  readRelayDatabasePoolOldestWaitMs,
  readRelayDatabasePoolPressure
} from './database/relay-database-pressure.js'
import { observeRelayDatabase } from './database/observed-relay-database.js'
import type { EdgeControl } from './edge-relay-control.js'
import { startDirectorEdge } from './edge-relay-director.js'
import { RelayObservability } from './observability/relay-observability.js'
import { createRelayLocalReadiness } from './process-lifecycle/relay-local-readiness.js'
import { createRelayReadiness } from './process-lifecycle/relay-readiness.js'
import {
  admissionRecorders,
  cellReserveOperations,
  regionalRehomeOperations
} from './relay-app-operations.js'

// Healthy cells peak at 2 waiters; a pool’s worth queued past half the 2s timeout means hellos already fail. Count floor ignores lone slow waiters.
const HOST_HELLO_SHED_OLDEST_WAIT_MS = 1_000

type RelayServerOptions = {
  now?: () => number
  random?: () => number
  connectionLedgerLimits?: { hardCap: number; controlReserve: number }
  cellIncarnation?: string
  cellFlags?: () => AppliedControlFlags<CellFlags>
  // Runtime edge control (director/edge.json); absent, the edge runs on its boot config.
  edgeControl?: EdgeControl
}

export function createRelayServer(
  config: RelayConfig,
  database: RelayDatabase,
  options: RelayServerOptions = {}
) {
  const { now, random, cellFlags } = options
  const isDirector = config.role === 'director'
  const region = config.region ?? RELAY_DEFAULT_REGION
  const cellIncarnation = options.cellIncarnation ?? randomUUID()
  const observability = new RelayObservability({ role: config.role, cellId: config.cellId, region })
  const observedDatabase = observeRelayDatabase(database, observability)
  const databaseBusy = (): boolean =>
    readRelayDatabasePoolPressure(database).databasePoolWaiting > 0
  const databaseShedding = (): boolean =>
    readRelayDatabasePoolPressure(database).databasePoolWaiting >= config.databasePoolMax &&
    readRelayDatabasePoolOldestWaitMs(database) >= HOST_HELLO_SHED_OLDEST_WAIT_MS
  const relayJwks = createStaleIfErrorJWKSet(new URL(config.jwksUrl))
  const verifyRelayToken = createRelayTokenVerifier(config, relayJwks)
  const store = new RelayCredentialStore(observedDatabase, now)
  // Bound once the poller below exists; without one, no poll ever reads as dead.
  const pollEvidence: { deadCellVerdict?: ShadowSeatPoller['deadCellVerdict'] } = {}
  const assignments = new RelayAssignmentStore(observedDatabase, now, {
    requireLiveCells: isDirector,
    placementLoadBand: isDirector ? new PlacementLoadBand(random) : undefined,
    regionalRehomeCohortPercent: config.regionCorrectionCohortPercent ?? 0,
    // The director runs in the database's region; only its rehome readers use this.
    regionalRehomeDirectorRegion: isDirector ? region : undefined,
    recordControlRenewal: (durationMs, outcome) =>
      observability.recordControlRenewal(durationMs, outcome),
    deadCellVerdict: (cellId, at) => pollEvidence.deadCellVerdict?.(cellId, at) ?? null
  })
  const edge = startDirectorEdge(config, observedDatabase, options)
  const readiness = createRelayReadiness(observedDatabase, config.jwksUrl, {
    jwksGraceMs: config.readinessJwksGraceMs,
    sqlGraceMs: config.readinessSqlGraceMs,
    observe: (observation) => observability.recordReadiness(observation),
    observeGrace: (event) => observability.recordReadinessGrace(event)
  })
  // Only actual booking activity may feed reserve dead-man; configured-on directors missing map/credentials book nothing.
  const placing = { on: false }
  const shadowSeatPoller = startShadowSeatPoller(config, {
    listCells: () => assignments.seatFeedCells(),
    reserver: () => placing.on
  })
  pollEvidence.deadCellVerdict = shadowSeatPoller?.deadCellVerdict
  const shadowCompare = shadowSeatPoller
    ? new ShadowDirectoryCompare(shadowSeatPoller.directory, now)
    : undefined
  const directorId = randomUUID()
  const reserve =
    shadowSeatPoller && config.rehomeAudience
      ? startDirectorReservePlacement({
          config,
          rehomeAudience: config.rehomeAudience,
          database: observedDatabase,
          databaseBusy,
          assignments,
          poller: shadowSeatPoller,
          directorId,
          now,
          random
        })
      : undefined
  const reservePlacement = reserve?.placement
  placing.on = reservePlacement?.placementMode === 'on'

  const connectionLimits =
    config.connectionHardCap === undefined
      ? null
      : (options.connectionLedgerLimits ?? {
          hardCap: config.connectionHardCap,
          controlReserve: RELAY_ADMISSION_BUDGETS.reservedHostControls
        })
  const connectionLedger =
    connectionLimits &&
    new RelayConnectionLedger(connectionLimits.hardCap, connectionLimits.controlReserve)
  const admission = new UpgradeAdmission(
    connectionLedger,
    connectionLimits ? connectionLimits.hardCap - connectionLimits.controlReserve : undefined
  )
  const cellReserve =
    config.role === 'cell' &&
    connectionLedger &&
    config.connectionHardCap !== undefined &&
    config.connectionUnobservedBound !== undefined
      ? createCellReserveMode({
          config,
          ledger: connectionLedger,
          placementCeiling: cellPlacementCeiling(
            config.connectionHardCap,
            config.connectionUnobservedBound
          ),
          cellFlags,
          now
        })
      : undefined
  const queuedBytes = new ProcessQueuedByteBudget()
  const sessions = new HostSessionRegistry({
    config,
    verifyRelayToken,
    store,
    assignments,
    queuedByteBudget: queuedBytes,
    observer: observability,
    now,
    random,
    cellIncarnation,
    assignmentLeaseShadow: new AssignmentLeaseShadow({
      enabled: () => cellFlags?.().flags.ticketCheck === 'shadow',
      key: config.assignmentSigningKey,
      cellId: config.cellId
    }),
    reserveAdmission:
      cellReserve &&
      cellReserveAdmission({ config, reserve: cellReserve, databaseShedding, cellFlags })
  })
  if (cellReserve) {
    startCellReserveModeWatch({
      cellId: config.cellId,
      cellIncarnation,
      reserve: cellReserve,
      sessions,
      assignments,
      databaseBusy,
      cellFlags,
      now
    })
  }

  const runtimeCounts = () => {
    const ledgerCounts = connectionLedger?.counts()
    const auditDrops = store.resumeAudit.drops()
    return {
      totalConnections: admission.totalConnections,
      preAuthConnections: admission.preAuthConnections,
      ...sessions.runtimeCounts(),
      queuedBytes: queuedBytes.current(),
      ...(config.role === 'cell'
        ? { resumeAuditDropped: auditDrops.overflow + auditDrops.aged }
        : {}),
      ...(ledgerCounts
        ? {
            inFlightConnections: ledgerCounts.inFlightConnections,
            reservedConnectionUnits: ledgerCounts.reservedConnectionUnits,
            enforcedConnectionUnits: ledgerCounts.enforcedConnectionUnits
          }
        : {})
    }
  }
  const app = createRelayApp(config, {
    store,
    assignments,
    drain: (graceMs, drainOptions) => sessions.drain(graceMs, drainOptions ?? {}),
    drainHost: (input) => sessions.drainHost(input),
    ...regionalRehomeOperations({
      sessions,
      assignments,
      runtimeSafety: () => ({
        ...observability.regionalRehomeRuntimeSafety(),
        ...readRelayDatabasePoolPressure(database)
      }),
      now
    }),
    cellIncarnation,
    cellSeatFeed: (sinceSeq) => sessions.seatFeed(sinceSeq),
    cellFlags,
    ...(cellReserve ? cellReserveOperations(sessions, cellReserve) : {}),
    isDraining: () => sessions.isDraining(),
    runtimeCounts,
    ready: readiness.check,
    readinessDegradation: () => readiness.degradedDependencies(),
    readinessLocal: () => cellFlags?.().flags.readinessLocal ?? false,
    relayJwks,
    localReadiness: createRelayLocalReadiness({
      listening: () => server.listening,
      keys: relayJwks,
      failingDependencies: () => readiness.failingDependencies()
    }),
    ...admissionRecorders(observability),
    shadowSeats: shadowSeatPoller?.directory,
    reservePlacement,
    edgeAssignments: edge?.assignments,
    compareShadowSeats:
      shadowCompare &&
      ((route, identity, answer) => {
        shadowCompare.compare(route, identity, answer)
      })
  })
  const observedFetch: typeof app.fetch = async (...args) => {
    const startedAt = performance.now()
    try {
      return await app.fetch(...args)
    } finally {
      observability.recordHttp(performance.now() - startedAt)
    }
  }
  const server = createAdaptorServer({ fetch: observedFetch })
  const upgrades = attachRelayUpgrades(server, {
    config,
    store,
    assignments,
    edgeAssignments: edge?.assignments,
    sessions,
    connectionLedger,
    admission,
    observability,
    verifyRelayToken,
    databaseShedding,
    reserveBook: cellReserve?.book
  })
  server.on('close', () => {
    upgrades.close()
    store.resumeAudit.stop()
    reserve?.rehomeSwitch?.stop()
    edge?.evacuation?.stop()
  })
  return {
    server,
    sessions,
    store,
    assignments,
    queuedBytes,
    observability,
    runtimeCounts,
    connectionSnapshot: () => connectionLedger?.snapshot(),
    ready: readiness.check,
    cellIncarnation,
    shadowSeatPoller,
    directorId,
    reservePlacement
  }
}
