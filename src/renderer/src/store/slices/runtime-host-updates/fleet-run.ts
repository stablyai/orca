import type { StateCreator } from 'zustand'
import type { AppState } from '../../types'
import type { UpdateStatus } from '../../../../../shared/updater/update-status-types'
import { downloadRemoteServerUpdate } from '../../../../../shared/remote-runtime/host-updates/remote-server-update-stages'
import type { RemoteServerUpdateEntry as Row } from '../../../../../shared/remote-runtime/host-updates/remote-server-update-entry'
import { remoteServerUpdateErrorMessage } from '@/runtime/hosts/updates/remote-server-update-errors'
import { runRemoteServerUpdateBatch } from '@/runtime/hosts/updates/remote-server-update-batch'
import { selectFleetTarget } from '@/components/maintenance/update-card/fleet-update-model'
import { createTransport, replaceOwnEntry } from './remote-server-update-store-transport'
import * as model from './fleet-run-engine'
import type { FleetRun, Get, StoreSet } from './fleet-run-engine'

export type FleetRunSlice = {
  remoteServerUpdatesRunPhase: model.FleetRunPhase
  fleetRun: FleetRun | null
  /** A fleet click during a check; it runs, every guard read again, once checks settle. */
  queuedFleetAction: (() => void) | null
  /** Update all: downloads this app's update and stages every server that can follow it. */
  startFleetUpdate: () => Promise<void>
  /** Restart all: staged servers, then this app; `shownChats` is the impact the card showed. */
  restartFleet: (shownChats?: number) => Promise<void>
  endFleetRun: () => void
  /** Run by setUpdateStatus with the status it replaced. */
  handleFleetDesktopStatus: (previous: UpdateStatus) => void
}

const atVersion = (status: UpdateStatus | null, states: UpdateStatus['state'][], version: string) =>
  !!status && states.includes(status.state) && 'version' in status && status.version === version

/** Ends the run now when staged, or once the staging batch drains. */
function endRun(get: Get, set: StoreSet, run: FleetRun | null, end: 'idle' | 'supersede'): void {
  const { fleetRun, remoteServerUpdatesRunPhase: phase } = get()
  if (run && fleetRun?.generation === run.generation && ['staging', 'staged'].includes(phase)) {
    set({ fleetRun: { ...fleetRun, end } })
    if (phase === 'staged') {
      settleRun(get, set, run)
    }
  }
}

function settleRun(get: Get, set: StoreSet, run: FleetRun): void {
  const end = get().fleetRun?.end
  const rows = new Map(get().remoteServerUpdates)
  // Superseded: rows staged at the replaced target wait for the new one.
  for (const [id, row] of end === 'supersede' ? rows : []) {
    if (row.stage?.target === run.target) {
      rows.set(id, { ...row, phase: 'available', stage: undefined })
    }
  }
  const idle = { remoteServerUpdates: rows, fleetRun: null, ...model.fleetRunPhase('idle') }
  const staged = !end && model.fleetRows(get(), run.target).staged.length > 0
  set(staged ? model.fleetRunPhase('staged') : idle)
  model.runOwedRecheck(get, set)
  if (end === 'supersede') {
    void get().startFleetUpdate()
  }
}

/** Starts this app's download; a refusal ends the run like a desktop error. */
async function dispatchDesktopLeg(get: Get, set: StoreSet, run: FleetRun): Promise<void> {
  const { download, getStatus } = window.api.updater
  const started = await download()
    .then(getStatus)
    .catch(() => null)
  if (!atVersion(started, ['downloading', 'downloaded'], run.target)) {
    endRun(get, set, run, 'idle')
  }
}

async function stage(get: Get, set: StoreSet, run: FleetRun, rows: Row[]): Promise<void> {
  const { target, generation } = run
  const state = get()
  const map = new Map(state.remoteServerUpdates)
  const queued = rows.map((row) => {
    const pairingRevision = model.pairingRevisionOf(state, row.environmentId) ?? 0
    const stage = { target, generation, pairingRevision, runtimeId: null }
    const next: Row = { ...row, phase: 'queued', error: null, targetVersion: target, stage }
    map.set(row.environmentId, next)
    return next
  })
  set({ remoteServerUpdates: map })
  const worker = async (row: Row): Promise<void> => {
    let shown = row
    const write = (next: Row) => {
      replaceOwnEntry(get, set, shown, next)
      shown = next
    }
    const pairings = new Map([[row.environmentId, row.stage?.pairingRevision ?? 0]])
    try {
      const snap = await createTransport(pairings).getUpdaterStatus(row.environmentId)
      // A download the server already holds at the target resumes, even on a new runtime.
      const resume = atVersion(snap.status, ['downloading', 'downloaded'], run.target)
      const result = await downloadRemoteServerUpdate(
        { ...row, runtimeId: snap.runtimeId, currentVersion: snap.appVersion },
        createTransport(pairings, undefined, snap.runtimeId),
        write,
        resume ? { from: snap } : { checkedStatus: snap }
      )
      // A result for a replaced target is written back as available, never staged.
      const fenced = get().fleetRun?.end === 'supersede'
      write(
        !fenced && result.phase === 'downloaded' && result.targetVersion === run.target
          ? { ...result, stage: { ...row.stage!, runtimeId: snap.runtimeId } }
          : { ...result, phase: fenced ? 'available' : result.phase, stage: undefined }
      )
    } catch (error) {
      const message = remoteServerUpdateErrorMessage(error)
      write({ ...shown, phase: 'failed', progress: null, stage: undefined, error: message })
    }
  }
  await runRemoteServerUpdateBatch(queued, 2, worker, () => Boolean(get().fleetRun?.end))
  // Rows the drained batch never started go back to what they were.
  queued.forEach((own, i) => replaceOwnEntry(get, set, own, rows[i]))
  settleRun(get, set, run)
}

export const createFleetRunSlice: StateCreator<AppState, [], [], FleetRunSlice> = (set, get) => {
  let generation = 0
  return {
    remoteServerUpdatesRunPhase: 'idle',
    fleetRun: null,
    queuedFleetAction: null,

    startFleetUpdate: async () => {
      const state = get()
      const phase = state.remoteServerUpdatesRunPhase
      const kept = phase === 'staged' ? state.fleetRun : null
      const target = kept?.target ?? selectFleetTarget(state)
      if (state.remoteServerUpdatesChecking) {
        set({ queuedFleetAction: () => void get().startFleetUpdate() })
        return
      }
      if ((phase !== 'idle' && !kept) || !target || !model.fleetAdmits(state, target)) {
        return
      }
      const { staged, toStage } = model.fleetRows(state, target)
      if (toStage.length === 0 && (kept || staged.length === 0)) {
        return
      }
      // Claimed in the same tick as the selection, so no refresh can clone these rows first.
      const run = kept ?? { target, generation: ++generation }
      set({ fleetRun: run, ...model.fleetRunPhase(toStage.length > 0 ? 'staging' : 'staged') })
      if (state.updateStatus.state !== 'downloaded') {
        void dispatchDesktopLeg(get, set, run)
      }
      await (toStage.length > 0 && stage(get, set, run, toStage))
    },

    restartFleet: (shownChats) => model.restartFleetRun(get, set, shownChats),

    endFleetRun: () => endRun(get, set, get().fleetRun, 'idle'),

    handleFleetDesktopStatus: (previous) => {
      const state = get()
      const { fleetRun: run, updateStatus: status, remoteServerUpdatesRunPhase: phase } = state
      if (!run || run.end || phase === 'idle' || phase === 'running') {
        return
      }
      const offered = atVersion(status, ['available'], run.target)
      const ends = ['error', 'not-available', 'idle'].includes(status.state)
      const latch = state.fleetTargetLatch
      if (phase === 'installing') {
        // Main gave up on an install the servers are already restarting for.
        if (status.state === 'error' && (status.failurePhase === 'install' || status.retryAction)) {
          run.abort?.()
        }
      } else if (ends || (offered && model.takesOver(state))) {
        endRun(get, set, run, 'idle')
      } else if (latch !== null && latch !== run.target) {
        // During a check this waits for drainFleetQueue, so it never races the refresh.
        if (!state.remoteServerUpdatesChecking) {
          endRun(get, set, run, 'supersede')
        }
      } else if (offered && !atVersion(previous, ['available'], run.target)) {
        void dispatchDesktopLeg(get, set, run)
      }
    }
  }
}
