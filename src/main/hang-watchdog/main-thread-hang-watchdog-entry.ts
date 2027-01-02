import { isHangWatchdogWorkerData } from './hang-watchdog-worker-protocol'
import { isMainThread, parentPort, workerData } from 'node:worker_threads'
import { createHangWatchdogDetectionLoop } from './hang-watchdog-detection-loop'
import * as hangMarker from './hang-detection-marker'
import type { HangObservation } from './hang-observations'
import { captureHangSnapshot } from './hang-snapshot'
import { createWatchdogHangCapture, type MenuBarCaptureState } from './watchdog-hang-capture'
import {
  buildHangObservationRecord,
  createHangObservationEnricher,
  createPowerReceiptState,
  escalationFields,
  recoveredTier,
  shouldStampHangTick,
  stallRecoveredMessage,
  tierForSilence,
  type ObserveOptions,
  type WatchdogEnrichDeps
} from './hang-stall-tier'
import type {
  HangWatchdogToMainMessage,
  HangWatchdogWorkerData,
  MainToHangWatchdogWorkerMessage
} from './hang-watchdog-worker-protocol'

type HangWatchdogPort = {
  on: (event: 'message', listener: (message: MainToHangWatchdogWorkerMessage) => void) => unknown
  close: () => void
  postMessage?: (message: HangWatchdogToMainMessage) => void
}

export type WatchdogRuntimeDeps = WatchdogEnrichDeps & {
  monotonicNow?: () => number
  renameFile?: (from: string, to: string) => Promise<void>
  captures?: ReturnType<typeof createWatchdogHangCapture>
  syncFallback?: boolean
}

export function runWatchdog(
  config: HangWatchdogWorkerData,
  port: HangWatchdogPort | null = parentPort,
  deps?: WatchdogRuntimeDeps
): void {
  if (!port) {
    return
  }
  const syncFallback = deps?.syncFallback ?? process.platform === 'darwin'
  const store = hangMarker.createHangObservationStore(
    config.markerPath,
    hangMarker.readAvailableHangDetectionMarker,
    (path, marker) => loop.runBlocked(() => hangMarker.writeHangDetectionMarker(path, marker)),
    deps?.renameFile,
    syncFallback
  )
  let sequence = 0
  let activeStallId: string | null = null
  let hangStartedAt: number | null = null
  let lastHangTickWrittenAt: number | null = null
  let wroteThisTick = false
  let stopped = false
  const menuBar: MenuBarCaptureState = { showMenuBarIcon: null, menuBarHost: null }
  const power = createPowerReceiptState(config.checkIntervalMs)
  const shouldCapture = !isMainThread || Boolean(deps?.captures)
  const update = (id: string, change: Partial<HangObservation>): void => {
    if (store.update(id, change, activeStallId)) {
      wroteThisTick = true
    }
  }
  const clearActive = (): void => {
    activeStallId = null
    hangStartedAt = null
    lastHangTickWrittenAt = null
  }
  const captures =
    deps?.captures ??
    createWatchdogHangCapture({
      parentPid: config.parentPid,
      artifactDirectory: config.artifactDirectory,
      processMetadata: config.processMetadata,
      publish: update,
      onIdle: () => port.close()
    })
  const enricher = createHangObservationEnricher({
    workerEntry: __filename,
    tracePath: config.tracePath,
    isStopped: () => stopped,
    hasRecord: (id) => Boolean(store.find(id)),
    update,
    deps
  })
  const captureIfActive = (id: string, snapshot: MenuBarCaptureState): void => {
    const current = store.find(id)
    if (shouldCapture && activeStallId === id && current) {
      captures.capture(current, snapshot)
    }
  }
  const afterMarkerPersisted = (run: () => void): void => {
    void store.waitSettled(hangMarker.HANG_MARKER_PERSIST_WAIT_MS).then(() => {
      if (!stopped) {
        run()
      }
    })
  }
  const observe = (
    kind: HangObservation['kind'],
    durationMs: number,
    startedAt: number,
    options: ObserveOptions = {}
  ): string => {
    const snapshot = captureHangSnapshot()
    const now = snapshot.wallMs ?? Date.now()
    const { initialSleepAssociated, powerEvents } = power.sleepAssociation(kind, startedAt, now)
    const record = buildHangObservationRecord({
      id: `${config.parentPid}:${now}:${++sequence}`,
      kind,
      now,
      parentPid: config.parentPid,
      durationMs,
      snapshot,
      powerEvents,
      initialSleepAssociated,
      appVersion: config.processMetadata?.appVersion,
      options
    })
    const live = kind === 'heartbeat-stall' && !options.recovered
    if (live) {
      activeStallId = record.id
      hangStartedAt = record.tier === 'hang' ? now : null
      lastHangTickWrittenAt = record.tier === 'hang' ? now : null
    }
    power.openReceiptWindow(record.id)
    if (store.add(record, live, activeStallId)) {
      wroteThisTick = true
    }
    // Persist the marker before spawning sample/sysctl/vm_stat so a uv_spawn block cannot lose it.
    const menuBarSnapshot = { ...menuBar }
    afterMarkerPersisted(() => {
      const current = store.find(record.id)
      if (!current) {
        return
      }
      if (live && record.tier === 'hang') {
        captureIfActive(record.id, menuBarSnapshot)
      }
      enricher.enrich(current)
    })
    return record.id
  }
  const reportRecovered = (id: string, unresponsiveMs: number, endedAt: number): void => {
    port.postMessage?.(stallRecoveredMessage(store.find(id), unresponsiveMs, endedAt))
  }
  const monotonicNow =
    deps?.monotonicNow ?? (process.platform === 'linux' ? () => performance.now() : undefined)
  const loop = createHangWatchdogDetectionLoop({
    timeoutMs: config.timeoutMs,
    checkIntervalMs: config.checkIntervalMs,
    now: () => Date.now(),
    monotonicNow,
    stallMs: config.stallMs,
    onStallDetected: (durationMs) => {
      const startedAt = Date.now() - durationMs
      if (power.suspendedSince(startedAt)) {
        return false
      }
      observe('heartbeat-stall', durationMs, startedAt, { tier: 'stall' })
      return true
    },
    onHangDetected: (durationMs) => {
      const now = Date.now()
      const startedAt = now - durationMs
      if (power.suspendedSince(startedAt)) {
        return false
      }
      const stall = activeStallId ? store.find(activeStallId) : undefined
      if (!stall) {
        observe('heartbeat-stall', durationMs, startedAt, { tier: 'hang' })
        return true
      }
      const escalated = escalationFields(stall, durationMs)
      hangStartedAt = escalated.escalatedAt ?? now
      lastHangTickWrittenAt = now
      // Same record (and detectedAt) so the native artifact still pairs with it at next launch.
      update(stall.id, escalated)
      const menuBarSnapshot = { ...menuBar }
      afterMarkerPersisted(() => captureIfActive(stall.id, menuBarSnapshot))
      return true
    },
    onHangResolved: (unresponsiveMs) => {
      const endedAt = Date.now()
      if (!activeStallId) {
        return
      }
      const id = activeStallId
      clearActive()
      const stall = store.find(id)
      const resolution = captureHangSnapshot()
      if (syncFallback && stall) {
        resolution.wallMs = stall.detectedAt + Math.max(0, unresponsiveMs - stall.durationMs)
      }
      const tier = recoveredTier(store.find(id), resolution, unresponsiveMs, config.timeoutMs)
      update(id, { selfRecovered: true, resolution, tier })
      if (syncFallback) {
        void store.waitSettled(hangMarker.HANG_MARKER_PERSIST_WAIT_MS)
      }
      power.openReceiptWindow(id)
      reportRecovered(id, unresponsiveMs, endedAt)
    },
    onStallEndedBySleep: (durationMs) => {
      const stall = activeStallId ? store.find(activeStallId) : undefined
      clearActive()
      // Marks the stall as ended by the machine, so next launch does not treat it as an unrecovered hang.
      if (stall) {
        if (!stall.watchdogGap) {
          update(stall.id, {
            watchdogGap: { observedAt: Date.now(), durationMs, snapshot: captureHangSnapshot() }
          })
        }
        if (syncFallback) {
          void store.waitSettled(hangMarker.HANG_MARKER_PERSIST_WAIT_MS)
        }
      }
    },
    onStallMissed: (durationMs, startedAt) => {
      const endedAt = Date.now()
      if (!power.suspendedSince(startedAt)) {
        const tier = tierForSilence(durationMs, config.timeoutMs)
        const id = observe('heartbeat-stall', durationMs, startedAt, { tier, recovered: true })
        reportRecovered(id, durationMs, endedAt)
      }
    },
    onUnansweredLateChecks: (silentMs, startedAt) => observe('watchdog-gap', silentMs, startedAt),
    onWatchdogGap: (durationMs, startedAt) => {
      const overlapping = store.findLast(
        (item) =>
          item.kind === 'heartbeat-stall' &&
          (item.id === activeStallId || (item.resolution?.wallMs ?? -1) >= startedAt)
      )
      if (overlapping) {
        update(overlapping.id, {
          watchdogGap: { observedAt: Date.now(), durationMs, snapshot: captureHangSnapshot() }
        })
        power.openReceiptWindow(overlapping.id)
      } else {
        observe('watchdog-gap', durationMs, startedAt)
      }
    }
  })
  const checkTimer = setInterval(() => {
    wroteThisTick = false
    loop.tick()
    if (wroteThisTick) {
      return
    }
    const tickNow = Date.now()
    const active = activeStallId ? store.find(activeStallId) : undefined
    if (active?.tier === 'stall') {
      update(active.id, { watchdogTickAt: tickNow })
      return
    }
    if (active?.tier === 'hang') {
      const startedAt = hangStartedAt ?? active.escalatedAt ?? active.detectedAt
      const lastWrittenAt = lastHangTickWrittenAt ?? startedAt
      if (shouldStampHangTick(tickNow, startedAt, lastWrittenAt)) {
        lastHangTickWrittenAt = tickNow
        update(active.id, { watchdogTickAt: tickNow })
        return
      }
    }
    store.retryIfUnsettled()
  }, config.checkIntervalMs)
  port.on('message', (message) => {
    if (stopped) {
      return
    }
    if (message.type === 'heartbeat') {
      loop.recordHeartbeat()
    } else if (message.type === 'menu-bar-setting') {
      Object.assign(menuBar, message.state)
    } else if (message.type === 'power-event') {
      loop.restartLateChecks()
      power.handlePowerEvent(message, store.find, update)
    } else if (message.type === 'shutdown') {
      // Main sent this, so it answered: a stall still open here ended in a clean quit.
      if (activeStallId) {
        update(activeStallId, { selfRecovered: true, resolution: captureHangSnapshot() })
        clearActive()
      }
      // A recovery queued behind an async write would otherwise be lost at exit.
      store.flushPending()
      stopped = true
      power.clearReceiptWindow()
      clearInterval(checkTimer)
      enricher.abort()
      captures.shutdown()
    }
  })
}

if (!isMainThread && isHangWatchdogWorkerData(workerData)) {
  runWatchdog(workerData)
} else if (!isMainThread && workerData === 'orca-hang-pressure') {
  void import('./hang-incident-snapshot')
    .then(({ serveMacPressureProbe }) => serveMacPressureProbe())
    .catch(() => parentPort?.close())
}
