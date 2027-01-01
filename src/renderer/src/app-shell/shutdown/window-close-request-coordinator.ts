/** App owns the close subscription even without Terminal mounted (#5144); run unsaved-work guards, then rich confirmation or the landing-page fallback. */

import { showShutdownCheckpointFailureToast } from '@/app-shell/shutdown/shutdown-checkpoint-failure-toast'
import {
  formatShutdownCheckpointFailureReason,
  ORCA_RENDERER_SHUTDOWN_CHECKPOINT_ABORTED_EVENT,
  publishShutdownCheckpointFailureReason
} from '#shared/app-lifecycle/shutdown/renderer-shutdown-events'

type WindowCloseRequestHandler = (data: { isQuitting: boolean }) => void

/** False stops the close at once; 'stay' stops it after the other guards have saved theirs. */
export type WindowCloseAnswer = boolean | 'stay'
type WindowCloseGuard = () => WindowCloseAnswer | Promise<WindowCloseAnswer>

let activeHandler: WindowCloseRequestHandler | null = null
// Explicit app quits may degrade durable-session checkpoints to avoid trapping the user (#15352); arbitrary unload remains strict.
let windowCloseCheckpointInProgress = false

// A second failed durable write closes anyway, as before this wait existed, so a broken disk cannot trap quit.
let durableCloseCheckpointFailed = false

export function isWindowCloseCheckpointInProgress(): boolean {
  return windowCloseCheckpointInProgress
}

let pendingCloseCheckpoint: Promise<boolean> | null = null

/** Null means an earlier close already awaits this write; main counts its answer for the newer request too. */
export async function prepareWindowCloseCheckpoint(): Promise<boolean | null> {
  if (pendingCloseCheckpoint) {
    await pendingCloseCheckpoint
    return null
  }
  pendingCloseCheckpoint = stageWindowCloseCheckpoint()
  try {
    return await pendingCloseCheckpoint
  } finally {
    pendingCloseCheckpoint = null
  }
}

/** Close proceeds only after the checkpoint it staged is durable; a failed write cancels the close once. */
async function stageWindowCloseCheckpoint(): Promise<boolean> {
  windowCloseCheckpointInProgress = true
  let accepted: boolean
  try {
    accepted = window.dispatchEvent(new Event('beforeunload', { cancelable: true }))
  } finally {
    windowCloseCheckpointInProgress = false
  }
  if (!accepted) {
    return false
  }
  try {
    await window.api.app.awaitBeforeUnloadCheckpoint()
    durableCloseCheckpointFailed = false
    return true
  } catch (error) {
    if (durableCloseCheckpointFailed) {
      console.error('[app] Session snapshot still could not be saved; closing anyway', error)
      return true
    }
    durableCloseCheckpointFailed = true
    publishShutdownCheckpointFailureReason(formatShutdownCheckpointFailureReason(error))
    // Re-stage on the next close attempt instead of trusting the failed checkpoint.
    window.dispatchEvent(new Event(ORCA_RENDERER_SHUTDOWN_CHECKPOINT_ABORTED_EVENT))
    return false
  }
}

const closeCancelledListeners = new Set<() => void>()

/** The user, or a save that failed, kept the window open: a restart that asked for the close is off. */
export function onWindowCloseCancelled(listener: () => void): () => void {
  closeCancelledListeners.add(listener)
  return () => {
    closeCancelledListeners.delete(listener)
  }
}

export function cancelWindowClose(): void {
  window.api.ui.cancelWindowClose()
  closeCancelledListeners.forEach((listener) => listener())
}

const closeGuards = new Set<WindowCloseGuard>()
// Ignore repeated close requests while a guard’s dialog is pending.
let closeInFlight: symbol | null = null

/** A new one for every close, so a guard can tell this close from an earlier one. */
export function windowCloseInFlight(): symbol | null {
  return closeInFlight
}

/** Unmounting Terminal hands rich close handling back to App’s fallback. */
export function setWindowCloseRequestHandler(handler: WindowCloseRequestHandler | null): void {
  activeHandler = handler
}

export function registerWindowCloseGuard(guard: WindowCloseGuard): () => void {
  closeGuards.add(guard)
  return () => {
    closeGuards.delete(guard)
  }
}

async function runWindowCloseGuards(): Promise<boolean> {
  let stays = false
  for (const guard of closeGuards) {
    const answer = await guard()
    if (!answer) {
      return false
    }
    stays ||= answer === 'stay'
  }
  return !stays
}

/** Run pre-close guards, then the mounted rich handler; with no workbench, confirm directly because no tabs need protection (#5144). */
export async function dispatchWindowCloseRequest(data: { isQuitting: boolean }): Promise<void> {
  if (closeInFlight) {
    return
  }
  closeInFlight = Symbol('window close')
  try {
    if (!(await runWindowCloseGuards())) {
      cancelWindowClose()
      return
    }
    if (activeHandler) {
      activeHandler(data)
      return
    }
    const accepted = await prepareWindowCloseCheckpoint()
    if (accepted === null) {
      return
    }
    if (accepted) {
      window.api.ui.confirmWindowClose()
      return
    }
    showShutdownCheckpointFailureToast()
    cancelWindowClose()
  } finally {
    closeInFlight = null
  }
}
