import { getTerminalNoticeLifetime } from '@/store/terminals/retirement/terminal-notice-lifetime'
import { forgetLocalPtyEffectiveShell } from '../ipc/local-pty-effective-shell'
import { prepareTerminalNoticeExit } from './pty-notice-exit'
import {
  bufferPreHandlerPtyExit,
  clearPreHandlerPtyState,
  consumePreHandlerPtyState,
  discardPreHandlerPtyState
} from './pty-pre-handler-buffer'

type PtyExitDelivery = {
  ptyId: string
  code: number
  /** Which lifetime of `ptyId` died. Absent when the execution host predates the field. */
  incarnationId?: string
  /** Main stopped this PTY so a new process could take its pane. */
  replacedByRestart?: boolean
  /** Its terminal host went away unexpectedly; the pane stays open to cold-restore on reveal. */
  hostLost?: boolean
  primary?: (code: number) => void
  sidecars: readonly ((code: number, context: { hadPrimary: boolean }) => void)[]
}

// Scope labels to synchronous delivery so no stale record can misclassify a later same-ID exit.
const replacedExitsInDelivery = new Set<string>()
const hostLostExitsInDelivery = new Set<string>()

/** Whether the exit being delivered hands the pane to a replacement rather than ending it. */
export function isPtyExitReplacedByRestart(ptyId: string): boolean {
  return replacedExitsInDelivery.has(ptyId)
}

/** Whether the exit being delivered came from unexpected terminal host loss. */
export function isPtyExitHostLost(ptyId: string): boolean {
  return hostLostExitsInDelivery.has(ptyId)
}

/** Delivers one exit to its primary owner and every observational sidecar. */
export function deliverPtyExitToHandlers(delivery: PtyExitDelivery): void {
  const finishNotice = prepareTerminalNoticeExit(
    getTerminalNoticeLifetime(delivery.ptyId),
    delivery.code,
    delivery.incarnationId
  )
  try {
    if (!delivery.replacedByRestart && !delivery.hostLost) {
      deliverClassifiedPtyExit(delivery)
      return
    }
    if (delivery.replacedByRestart) {
      replacedExitsInDelivery.add(delivery.ptyId)
    }
    if (delivery.hostLost) {
      hostLostExitsInDelivery.add(delivery.ptyId)
    }
    try {
      deliverClassifiedPtyExit(delivery)
    } finally {
      if (delivery.replacedByRestart) {
        replacedExitsInDelivery.delete(delivery.ptyId)
      }
      if (delivery.hostLost) {
        hostLostExitsInDelivery.delete(delivery.ptyId)
      }
    }
  } finally {
    forgetLocalPtyEffectiveShell(delivery.ptyId)
    finishNotice()
  }
}

function deliverClassifiedPtyExit(delivery: PtyExitDelivery): void {
  let firstError: unknown
  let hasError = false
  try {
    if (delivery.primary) {
      clearPreHandlerPtyState(delivery.ptyId)
      try {
        delivery.primary(delivery.code)
      } finally {
        // Exit ownership is final despite cleanup throws; duplicates cannot become pre-handler state for a later mount.
        consumePreHandlerPtyState(delivery.ptyId)
      }
    } else if (delivery.replacedByRestart || delivery.hostLost) {
      // Discard restart/host-loss exits and old bindings so later mounts cold-restore instead of replaying a dead PTY.
      discardPreHandlerPtyState(delivery.ptyId)
    } else {
      bufferPreHandlerPtyExit(delivery.ptyId, delivery.code, delivery.incarnationId)
    }
  } catch (error) {
    firstError = error
    hasError = true
  }

  for (const sidecar of delivery.sidecars) {
    try {
      sidecar(delivery.code, { hadPrimary: delivery.primary !== undefined })
    } catch (error) {
      if (!hasError) {
        firstError = error
        hasError = true
      }
    }
  }
  if (hasError) {
    throw firstError
  }
}
