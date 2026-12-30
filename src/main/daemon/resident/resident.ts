import type { HeadlessEmulatorOptions } from '../emulation/headless-emulator'
import { DAEMON_SESSION_SCROLLBACK_ROWS } from '../sessions/daemon-session-scrollback-window'
import {
  decompressCheckpointPayload,
  type EmulatorRecreateOptions,
  type SuspendedEmulatorCheckpoint
} from '../sessions/suspended-emulator-checkpoint'
import { Resident, restorable } from './emulator'
import { counters, group } from './activity'
import { reject } from './input'
import { fitsSnapshot } from './snapshot'
import { register } from './registration'

export { counters, group }
export type { Resident }

let enabled = false
export function configure(mode: string) {
  enabled = mode === 'trial' || mode === 'narrow'
  register(enabled ? { freshSession, resumeFromNativeCheckpoint } : undefined)
}
function unsupported(opts: HeadlessEmulatorOptions) {
  return (
    !enabled ||
    !Number.isInteger(opts.cols) ||
    !Number.isInteger(opts.rows) ||
    opts.scrollback === undefined ||
    !Number.isInteger(opts.scrollback) ||
    opts.scrollback < 0 ||
    opts.scrollback > DAEMON_SESSION_SCROLLBACK_ROWS ||
    !fitsSnapshot(opts.cols, opts.rows, opts.scrollback) ||
    process.platform !== 'darwin' ||
    (process.arch !== 'x64' && process.arch !== 'arm64') ||
    opts.pathFlavor === 'win32' ||
    opts.remotePosixFileUriAuthority ||
    opts.cols > 512 ||
    opts.rows > 320 ||
    opts.cols < 2 ||
    opts.rows < 2 ||
    opts.windowsPty ||
    opts.onQueryReply ||
    opts.wslDistro ||
    opts.uncHost
  )
}
function freshSession(opts: HeadlessEmulatorOptions) {
  if (unsupported(opts)) {
    counters.startedStock++
    group.changed?.()
    return null
  }
  try {
    return new Resident(opts)
  } catch {
    counters.bypassed++
    group.changed?.()
    return null
  }
}

const decline = (reason: string) => {
  counters.restoreDenied[reason] = (counters.restoreDenied[reason] ?? 0) + 1
  return null
}
function resumeFromNativeCheckpoint(
  checkpoint: SuspendedEmulatorCheckpoint,
  opts: EmulatorRecreateOptions,
  pendingData?: string
) {
  // Imported handovers never carry local engine ownership.
  if (!enabled || !restorable.has(checkpoint) || !pendingData) {
    return null
  }
  const options = { ...opts, cols: checkpoint.cols, rows: checkpoint.rows }
  if (unsupported(options)) {
    return decline('options')
  }
  if (reject('', pendingData)) {
    return decline('first-write')
  }
  let candidate: Resident | undefined
  try {
    const { snapshot, extraState } = decompressCheckpointPayload(checkpoint)
    if (
      !extraState ||
      extraState.oscScanTail ||
      snapshot.pendingEscapeTailAnsi ||
      extraState.parserPending
    ) {
      return decline('parser')
    }
    const kitty = extraState.kitty
    if (
      kitty &&
      (kitty.flags ||
        kitty.mainFlags ||
        kitty.altFlags ||
        kitty.mainStack.length ||
        kitty.altStack.length)
    ) {
      return decline('keys')
    }
    const model = new Resident(options)
    candidate = model
    const reason = model.resume(snapshot, extraState, checkpoint.visibleProjection)
    if (reason) {
      return decline(reason)
    }
    counters.restore++
    candidate = undefined
    return { emulator: model, recoveredFromFailure: false }
  } catch {
    return decline('exception')
  } finally {
    candidate?.dispose()
  }
}
