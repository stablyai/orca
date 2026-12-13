import { hasReachedAppVersion } from '../../../../../shared/app-lifecycle/identity/app-version'
import { resolveAutomaticUpdateMode } from '../../../../../shared/updater/automatic-update-mode'
import * as events from '../../../../../shared/updater/updater-renderer-events'
import { installRemoteServerUpdate } from '../../../../../shared/remote-runtime/host-updates/remote-server-update-stages'
import { runRemoteServerUpdate } from '../../../../../shared/remote-runtime/host-updates/remote-server-update-coordinator'
import {
  DEFAULT_REMOTE_SERVER_UPDATE_TIMING as TIMING,
  type RemoteServerUpdateEntry as Row
} from '../../../../../shared/remote-runtime/host-updates/remote-server-update-entry'
import { runRemoteServerUpdateBatch } from '@/runtime/hosts/updates/remote-server-update-batch'
import { remoteServerUpdateErrorMessage } from '@/runtime/hosts/updates/remote-server-update-errors'
import { unwrapRuntimeRpcResult } from '@/runtime/rpc/calls/runtime-rpc-result'
import * as fleet from '@/components/maintenance/update-card/fleet-update-model'
import { createTransport, replaceOwnEntry } from './remote-server-update-store-transport'
import type { AppState } from '../../types'

type Transport = ReturnType<typeof createTransport>
export type Get = () => AppState
export type StoreSet = (partial: Partial<AppState>) => void
export type FleetRunPhase = 'idle' | 'staging' | 'staged' | 'installing' | 'running'
/** Lives from the first step out of `idle` until the return there; `end` is set while draining. */
export type FleetRun = {
  target: string
  generation: number
  end?: 'idle' | 'supersede'
  impact?: number
  abort?: () => void
}

export const fleetRunPhase = (phase: FleetRunPhase) => ({
  remoteServerUpdatesRunPhase: phase,
  remoteServerUpdatesRunning: phase === 'staging' || phase === 'installing' || phase === 'running'
})

/** Main installs this download by itself, so a fleet run would race it. */
export const takesOver = ({ updateStatus, settings }: AppState): boolean =>
  updateStatus.automaticDownload === true && resolveAutomaticUpdateMode(settings) === 'auto'

/** The desktop update at `target` is the user's to drive, so servers can be staged with it. */
export function fleetAdmits(state: AppState, target: string): boolean {
  const status = state.updateStatus
  const offered =
    status.state === 'error'
      ? status.failurePhase === 'download' &&
        status.retryable !== false &&
        !status.retryAction &&
        !status.recovery &&
        state.fleetTargetLatch === target
      : (status.state === 'available' || status.state === 'downloaded') && status.version === target
  const held = status.state === 'downloaded' && (status.installing || status.teamRestart)
  return offered && !held && !status.requiredByTeam && !takesOver(state)
}

export const desktopReady = ({ updateStatus: status }: AppState, target: string): boolean =>
  status.state === 'downloaded' && status.version === target && !status.installing

export function pairingRevisionOf(state: AppState, id: string): number | undefined {
  const environment = state.runtimeEnvironments.find((item) => item.id === id)
  return environment && (environment.pairingRevision ?? environment.createdAt)
}

/** Downloaded at `target` for this pairing and runtime, and the host hasn't moved on by itself. */
export function isValidStagedRow(state: AppState, row: Row, target: string): boolean {
  const host = state.runtimeStatusByEnvironmentId.get(row.environmentId)
  return (
    row.phase === 'downloaded' &&
    row.stage?.target === target &&
    row.stage.pairingRevision === pairingRevisionOf(state, row.environmentId) &&
    (!host?.status?.runtimeId || host.status.runtimeId === row.stage.runtimeId) &&
    !hasReachedAppVersion(host?.appVersion ?? host?.status?.appVersion ?? '', target)
  )
}

export function fleetRows(state: AppState, target: string): { staged: Row[]; toStage: Row[] } {
  const rows = [...state.remoteServerUpdates.values()]
  const staged = rows.filter((row) => isValidStagedRow(state, row, target))
  const toStage = rows.filter((row) => {
    const host = state.runtimeStatusByEnvironmentId.get(row.environmentId)
    const kind = fleet.classifyRemoteFleetMachine(row, host, target, state.runningAppVersion)
    return kind === 'remote-auto' && row.phase !== 'restarting' && !staged.includes(row)
  })
  return { staged, toStage }
}

/** Once no check runs: replays the desktop status against the run, then any queued click. */
export function drainFleetQueue(get: Get, set: StoreSet): void {
  const state = get()
  if (state.remoteServerUpdatesChecking) {
    return
  }
  state.handleFleetDesktopStatus(state.updateStatus)
  const { fleetRun: run, remoteServerUpdatesRunPhase: phase, queuedFleetAction: action } = get()
  if (run && phase === 'staged' && fleetRows(get(), run.target).staged.length === 0) {
    state.endFleetRun()
  }
  if (action) {
    set({ queuedFleetAction: null })
    action()
  }
}

/** A Settings run only installs a valid staged row; a stale one runs in full. */
export const remoteRunner = (state: AppState, row: Row) =>
  row.stage && isValidStagedRow(state, row, row.stage.target)
    ? installRemoteServerUpdate
    : runRemoteServerUpdate

const DEADLINE_MS = 20_000
const UNCONFIRMED = { phase: 'restarting', progress: null, unconfirmed: true } as const
const ABORTS = [
  events.ORCA_UPDATER_QUIT_AND_INSTALL_ABORTED_EVENT,
  events.ORCA_APP_RESTART_ABORTED_EVENT
]

/** Chats each server says its restart stops; a server that doesn't answer is never installed. */
async function readImpact(rows: Row[]): Promise<Map<string, number>> {
  const counts = new Map<string, number>()
  await runRemoteServerUpdateBatch(rows, 6, async ({ environmentId: selector }) => {
    const call = { selector, method: 'updater.restartImpact', timeoutMs: 5_000 }
    const reply = window.api.runtimeEnvironments.call(call).then(unwrapRuntimeRpcResult)
    const impact: unknown = await reply.catch(() => null)
    if (impact && typeof impact === 'object' && 'chats' in impact && Array.isArray(impact.chats)) {
      counts.set(selector, impact.chats.length)
    }
  })
  return counts
}

/** Restart all: staged servers accept their restarts, then this app restarts last. */
export async function restartFleetRun(get: Get, set: StoreSet, shownChats?: number, retry = true) {
  const state = get()
  const run = state.fleetRun
  const queue = () => set({ queuedFleetAction: () => void get().restartFleet(shownChats) })
  if (state.remoteServerUpdatesChecking) {
    return queue()
  }
  if (!run || run.end || state.remoteServerUpdatesRunPhase !== 'staged') {
    return
  }
  const cohort = fleetRows(state, run.target).staged
  const [readiness, impact] = await Promise.all([
    window.api.updater.getInstallReadiness(run.target).catch(() => null),
    readImpact(cohort)
  ])
  // Every check below and the claim run in one synchronous tick.
  const now = get()
  const live = now.fleetRun
  const total = [...impact.values()].reduce((sum, count) => sum + count, 0)
  if (now.remoteServerUpdatesChecking) {
    return queue()
  }
  if (
    live?.generation !== run.generation ||
    now.remoteServerUpdatesRunPhase !== 'staged' ||
    !desktopReady(now, run.target) ||
    !fleetAdmits(now, run.target) ||
    !readiness?.ok
  ) {
    return
  }
  // A staged row keeps its identity until its pairing, runtime or target changes.
  const current = fleetRows(now, run.target).staged
  const changed = current.length !== cohort.length || current.some((row, i) => row !== cohort[i])
  if (changed && retry) {
    return restartFleetRun(get, set, shownChats, false)
  }
  if (changed || (shownChats !== undefined && total > shownChats)) {
    // Servers changed again, or more work stops than the card showed: show it, wait for a click.
    return set({ fleetRun: { ...live, impact: total } })
  }
  set(fleetRunPhase('installing'))
  const read = cohort.filter((row) => impact.has(row.environmentId))
  await installStaged(get, set, read)
  await restartDesktop(get, set, live)
}

/** Asks staged servers to restart until one shared deadline; a server with no reply by then may
 *  or may not have accepted, so it is marked unconfirmed and never asked again. */
async function installStaged(get: Get, set: StoreSet, rows: Row[]): Promise<void> {
  const deadline = Date.now() + DEADLINE_MS
  const inFlight = new Map<string, Row>()
  const write = (next: Row) => {
    const own = inFlight.get(next.environmentId)
    if (own) {
      replaceOwnEntry(get, set, own, next)
      inFlight.set(next.environmentId, next)
    }
  }
  const worker = async (row: Row): Promise<void> => {
    inFlight.set(row.environmentId, row)
    const pairings = new Map([[row.environmentId, row.stage?.pairingRevision ?? 0]])
    const transport = createTransport(pairings, undefined, row.stage?.runtimeId ?? undefined)
    // Each call outlives the deadline by a second, so a slow reply reads as unconfirmed.
    const timeoutMs = Math.max(1, deadline - Date.now()) + 1_000
    await installRemoteServerUpdate(row, transport, write, { until: 'accepted', timeoutMs })
    inFlight.delete(row.environmentId)
  }
  let timer = 0
  await Promise.race([
    runRemoteServerUpdateBatch(rows, 6, worker, () => Date.now() >= deadline),
    new Promise((resolve) => (timer = window.setTimeout(resolve, DEADLINE_MS)))
  ])
  window.clearTimeout(timer)
  // Late progress from these workers no longer owns the row, so it can't overwrite this.
  for (const own of inFlight.values()) {
    replaceOwnEntry(get, set, own, { ...own, ...UNCONFIRMED })
  }
  inFlight.clear()
}

/** Restarts this app last; any sign it won't restart runs the fallback exactly once. */
async function restartDesktop(get: Get, set: StoreSet, run: FleetRun): Promise<void> {
  let guard = 0
  const abort = (): void => {
    ABORTS.forEach((name) => window.removeEventListener(name, abort))
    window.clearTimeout(guard)
    if (get().fleetRun?.abort === abort) {
      void recoverFleetInstall(get, set, run)
    }
  }
  set({ fleetRun: { ...run, abort } })
  ABORTS.forEach((name) => window.addEventListener(name, abort))
  const admission = await window.api.updater.quitAndInstall().catch(() => null)
  if (!admission?.accepted) {
    abort()
  } else if (get().fleetRun?.abort === abort) {
    guard = window.setTimeout(abort, 120_000)
  }
}

/** This app didn't restart: settle each server the run asked to restart, then unlock controls. */
async function recoverFleetInstall(get: Get, set: StoreSet, run: FleetRun): Promise<void> {
  set({ fleetRun: { ...run, abort: undefined }, ...fleetRunPhase('running') })
  const rows = [...get().remoteServerUpdates.values()].filter((row) => row.phase === 'restarting')
  await runRemoteServerUpdateBatch(rows, 6, async (row) => {
    let shown = row
    const write = (next: Row) => {
      replaceOwnEntry(get, set, shown, next)
      shown = next
    }
    const transport = createTransport()
    // An accepted restart is waited for again, never sent twice.
    await (row.install && !row.unconfirmed
      ? installRemoteServerUpdate(row, transport, write, { install: row.install })
      : reconcileUnconfirmed(row, transport, run.target).then(write))
  }).finally(() => set({ fleetRun: null, ...fleetRunPhase('idle') }))
}

/** Where a server with no reply ended up, waiting a bounded time for it to come back. */
async function reconcileUnconfirmed(row: Row, transport: Transport, target: string): Promise<Row> {
  const entry = { ...row, unconfirmed: undefined }
  for (const until = Date.now() + TIMING.reconnectTimeoutMs; Date.now() < until;) {
    const snap = await transport.getUpdaterStatus(row.environmentId).catch(() => null)
    if (snap?.appVersion === target) {
      return { ...entry, phase: 'updated', currentVersion: target, stage: undefined }
    }
    if (snap) {
      // Same runtime, still holding the download: the server never got the restart.
      const held = snap.status.state === 'downloaded' && snap.status.version === target
      const kept = held && snap.runtimeId === row.runtimeId
      return { ...entry, phase: kept ? 'downloaded' : 'available' }
    }
    await transport.wait(TIMING.pollIntervalMs)
  }
  const error = remoteServerUpdateErrorMessage(new Error('remote_update_reconnect_timeout'))
  return { ...entry, phase: 'failed', stage: undefined, error }
}
