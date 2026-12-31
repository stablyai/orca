import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import {
  clearOwnershipReleaseHoldForPty,
  clearPtyDetachedFromWindow,
  markPtyDetachedFromWindow
} from '../../../../runtime/window-ownership/pty-ownership-release-hold'
import {
  clearProcessedPtyCharTotal,
  resetProcessedPtyCharTotals,
  exposeE2eTerminalPtyAckGate,
  getProcessedPtyCharTotals
} from './terminal-pty-ack-gate'
import { clearPreHandlerPtyState } from './pty-pre-handler-buffer'
import { deliverPtyExitToHandlers } from './pty-exit-delivery'
import {
  clearReceivedPtyCharTotal,
  resetReceivedPtyCharTotals,
  isPtyPushDeliveryBlackholed,
  startTerminalDeliveryWatchdog
} from './terminal-delivery-watchdog'
import { recordTerminalFreezeBreadcrumb } from '@/lib/pane-manager/render-health/terminal-freeze-breadcrumbs'
import { resyncRendererPtyVisibilityClaims } from './pty-renderer-delivery-claims'
import { installTerminalFreezeReport } from '../../render-health/diagnostics/terminal-freeze-report'
import {
  bufferPtyShutdownReplayData,
  ptyDataHandlers,
  ptyExitHandlers,
  ptyReplayHandlers
} from '../shutdown/pty-shutdown-data-suspension'
import { markCommittedPtyShutdowns } from '../shutdown/pty-shutdown-exit-deferral'
import { restorePtyModelsAfterPortReplacement } from './pty-model-restore-channel'
import { handleDispatchedPtyData } from './pty-data-dispatch'

// One IPC listener per channel routes by PTY ID, avoiding MaxListenersExceededWarning across many panes.

export type PtyDataMeta = {
  seq?: number
  rawLength?: number
  transformed?: boolean
  background?: boolean
  /** Main dropped this PTY's buffered output at the pending cap; repaint from the main-owned snapshot, not the live stream. */
  droppedOutput?: boolean
  /** Main can't prove this chunk starts at escape-parser ground: inside an escape, or 'unknown' after bytes it never saw. */
  midEscape?: true | 'unknown'
  /** A host image that arrived after this held chunk already shows the output up to here. */
  coveredThroughSeq?: number
  /**
   * What the program sent, where the host sent `data` instead because an image shows it. Only detectors that
   * look for text read it: never the terminal, the history, or what acts on bells, titles and the like.
   */
  coveredOutput?: string
  /** The bytes as they arrived, when this app took status reports out of them; places an image's end in them. */
  unstrippedData?: string
  /** The unfinished escape that the output, or an image of it, ended in before this. */
  escapeBefore?: string
  /** The end of that escape, when it was kept back until now and `data` starts with it. */
  heldBefore?: string
  /** The rest of a block behind the end of an image; status reports are taken out of the rest on its own. */
  isCut?: true
  /** The pane noted its arrival; it comes again after it was held back. */
  isNoted?: true
  /** How far the output had arrived by then. */
  arrivedSeq?: number
  /** Queries in `unstrippedData` that had their answers when it was held back, and are no longer in `data`. */
  answeredQueries?: 'sizes-and-attributes' | 'all'
  /** An older host's image comes before this, and nothing tells which unfinished escape that image ends in. */
  escapeUnknown?: true
}

/** Sidecar PTY-data observers, invoked AFTER the primary handler so a side-effect-only watcher can't delay xterm rendering. */
/** Per-PTY replay handlers on a dedicated pty:replay channel so the renderer can engage the replay guard and suppress xterm auto-replies. */
const ptyExitSidecars = new Map<
  string,
  Set<(code: number, context: { hadPrimary: boolean }) => void>
>()
export const ptyWriteUnavailableHandlers = new Map<string, (inputClosed?: boolean) => void>()
type HostReconnectHandlers = {
  onDroppedInput: (droppedInputPtyIds: readonly string[]) => void
  onReconnected: () => void
}
let hostReconnectHandlers: HostReconnectHandlers | null = null
let ptyDispatcherAttached = false

export function setHostReconnectHandlers(handlers: HostReconnectHandlers | null): void {
  hostReconnectHandlers = handlers
}

let pushListenerUnsubscribes: (() => void)[] = []

/** Detach and re-subscribe every push-channel listener; called by the delivery watchdog on a confirmed wedge. */
export function reattachPtyDispatcherPushListeners(): void {
  recordTerminalFreezeBreadcrumb('push-listeners-reattach', {
    staleListenerCount: pushListenerUnsubscribes.length
  })
  const stale = pushListenerUnsubscribes
  pushListenerUnsubscribes = []
  for (const unsubscribe of stale) {
    unsubscribe()
  }
  attachPtyPushListeners()
  resyncRendererPtyVisibilityClaims()
}

export function ensurePtyDispatcher(): void {
  if (ptyDispatcherAttached) {
    return
  }
  ptyDispatcherAttached = true
  exposeE2eTerminalPtyAckGate()
  installTerminalFreezeReport()
  attachPtyPushListeners()
  startTerminalDeliveryWatchdog({
    reattachPushListeners: reattachPtyDispatcherPushListeners,
    hasAttachedPtys: () => ptyDataHandlers.size > 0
  })
}

function attachPtyPushListeners(): void {
  const unsubscribes = pushListenerUnsubscribes
  unsubscribes.push(
    window.api.pty.onData((payload) => {
      // Why: e2e-only wedge simulation — drop the chunk exactly like the field failure (no receive count, ACK, or dispatch).
      if (isPtyPushDeliveryBlackholed()) {
        return
      }
      handleDispatchedPtyData(payload)
    })
  )
  attachPtySecondaryPushListeners(unsubscribes)
}

function attachPtySecondaryPushListeners(unsubscribes: (() => void)[]): void {
  const unsubscribeReset = window.api.pty.onDeliveryReset?.(() => {
    resetProcessedPtyCharTotals()
    resetReceivedPtyCharTotals()
    resyncRendererPtyVisibilityClaims()
    restorePtyModelsAfterPortReplacement()
  })
  if (unsubscribeReset) {
    unsubscribes.push(unsubscribeReset)
  }
  const unsubscribeDroppedInput = window.api.pty.onDroppedReconnectInput?.((dropped) => {
    hostReconnectHandlers?.onDroppedInput(dropped)
  })
  if (unsubscribeDroppedInput) {
    unsubscribes.push(unsubscribeDroppedInput)
  }
  const unsubscribeReconnect = window.api.pty.onReconnected?.(() => {
    hostReconnectHandlers?.onReconnected()
  })
  if (unsubscribeReconnect) {
    unsubscribes.push(unsubscribeReconnect)
  }
  const unsubscribeWriteUnavailable = window.api.pty.onWriteUnavailable?.((payload) => {
    ptyWriteUnavailableHandlers.get(payload.id)?.(payload.inputClosed)
  })
  if (unsubscribeWriteUnavailable) {
    unsubscribes.push(unsubscribeWriteUnavailable)
  }
  unsubscribes.push(
    window.api.pty.onReplay((payload) => {
      if (bufferPtyShutdownReplayData(payload.id, payload.data)) {
        return
      }
      ptyReplayHandlers.get(payload.id)?.(payload.data)
    })
  )
  unsubscribes.push(
    window.api.pty.onExit((payload) => {
      if (payload.preserveRendererBinding === true) {
        // Why: host-initiated remote sleep has no requester transaction in this renderer; classify its ordered exit before pane cleanup runs.
        markCommittedPtyShutdowns([payload.id])
      }
      // Why: main drops its accounting on exit; drop totals too so a reused id restarts at zero on both sides.
      clearProcessedPtyCharTotal(payload.id)
      clearReceivedPtyCharTotal(payload.id)
      clearOwnershipReleaseHoldForPty(payload.id)
      clearPtyDetachedFromWindow(payload.id)
      const sidecars = ptyExitSidecars.get(payload.id)
      ptyExitSidecars.delete(payload.id)
      const primary = ptyExitHandlers.get(payload.id)
      if (primary) {
        // Why: one-shot owner — remove before invoking so a throwing callback can't stay registered for a duplicate exit.
        ptyExitHandlers.delete(payload.id)
      }
      deliverPtyExitToHandlers({
        ptyId: payload.id,
        code: payload.code,
        // Buffered exits carry their PTY lifetime because reused IDs can name a new shell (#16970).
        ...(payload.incarnationId ? { incarnationId: payload.incarnationId } : {}),
        ...(payload.replacedByRestart === true ? { replacedByRestart: true } : {}),
        ...(payload.sleptLate === true ? { sleptLate: true } : {}),
        ...(payload.hostLost === true ? { hostLost: true } : {}),
        ...(payload.hostStopping === true ? { hostStopping: true } : {}),
        ...(primary ? { primary } : {}),
        sidecars: sidecars ? Array.from(sidecars) : []
      })
    })
  )
  const unsubscribeDetached = window.api.pty.onDetached?.((payload) => {
    // Why: main dropped this window's accounting on move; drop totals so returning/reused ids restart at zero.
    clearProcessedPtyCharTotal(payload.id)
    clearReceivedPtyCharTotal(payload.id)
    clearPreHandlerPtyState(payload.id)
    markPtyDetachedFromWindow(payload.id)
    clearOwnershipReleaseHoldForPty(payload.id, { drainRemaining: true })
  })
  if (unsubscribeDetached) {
    unsubscribes.push(unsubscribeDetached)
  }
  // Surface refused held input from a window move so users know typed keys were not written (REVIEW-55731).
  const unsubscribeHeldInputRefused = window.api.pty.onHeldInputRefused?.((payload) => {
    console.warn('[pty] held terminal input refused during window move:', {
      chars: payload.chars,
      reason: payload.reason
    })
    toast.warning(
      translate(
        'auto.components.Terminal.heldInputRefusedDuringMove',
        'Some terminal input could not be delivered while moving windows.'
      )
    )
  })
  if (unsubscribeHeldInputRefused) {
    unsubscribes.push(unsubscribeHeldInputRefused)
  }
  // Why: main probes on suspected lost ACKs; replying with processed totals lets it reconcile instead of resetting blindly.
  const unsubscribeResync = window.api.pty.onDeliveryResyncRequest?.((payload) => {
    window.api.pty.respondDeliveryResync?.({
      requestId: payload.requestId,
      processedCharsByPty: getProcessedPtyCharTotals()
    })
  })
  if (unsubscribeResync) {
    unsubscribes.push(unsubscribeResync)
  }
  // Why: tell main the pty:data listener is live; until it fires, bytes to a listener-less page are dropped-but-counted and pin the delivery gate.
  window.api.pty.rendererDispatcherReady?.()
}

export function subscribeToPtyExit(
  ptyId: string,
  watcher: (code: number, context: { hadPrimary: boolean }) => void
): () => void {
  ensurePtyDispatcher()
  let set = ptyExitSidecars.get(ptyId)
  if (!set) {
    set = new Set()
    ptyExitSidecars.set(ptyId, set)
  }
  set.add(watcher)
  return () => {
    const current = ptyExitSidecars.get(ptyId)
    if (!current) {
      return
    }
    current.delete(watcher)
    if (current.size === 0) {
      ptyExitSidecars.delete(ptyId)
    }
  }
}
