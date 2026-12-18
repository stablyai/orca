// In-flight verify-and-add requests, so a dialog's Cancel can abort the dial and ticket exchange by request id.
import type {
  PairingVerificationCancelResult,
  PairingVerificationStage
} from '../../../../shared/remote-runtime/pairing/remote-pairing-verification'

type PendingVerification = {
  controller: AbortController
  senderId: number
  cancelToken: string | undefined
  committed: boolean
  onStage?: (stage: PairingVerificationStage) => void
}

const pending = new Map<string, PendingVerification>()

export function beginPairingVerification(
  requestId: string | undefined,
  senderId: number,
  cancelToken: string | undefined,
  onStage?: (stage: PairingVerificationStage) => void
): {
  signal?: AbortSignal
  reportStage: (stage: PairingVerificationStage) => void
  markCommitted: () => void
  end: () => void
} {
  if (!requestId) {
    return {
      reportStage: (stage) => onStage?.(stage),
      markCommitted: () => {},
      end: () => {}
    }
  }
  if (pending.has(requestId)) {
    throw new Error('Pairing verification request id is already in use.')
  }
  const controller = new AbortController()
  const entry: PendingVerification = {
    controller,
    senderId,
    cancelToken,
    committed: false,
    onStage
  }
  pending.set(requestId, entry)
  return {
    signal: controller.signal,
    reportStage: (stage) => {
      if (!controller.signal.aborted) {
        onStage?.(stage)
      }
    },
    markCommitted: () => {
      if (pending.get(requestId) === entry) {
        entry.committed = true
      }
    },
    end: () => {
      if (pending.get(requestId) === entry) {
        pending.delete(requestId)
      }
    }
  }
}

function cancelPairingVerificationEntry(
  requestId: string,
  senderId: number,
  matchesToken: (entry: PendingVerification) => boolean
): PairingVerificationCancelResult {
  const entry = pending.get(requestId)
  if (!entry || entry.senderId !== senderId || !matchesToken(entry)) {
    return 'not-found'
  }
  if (entry.committed) {
    return 'committed'
  }
  pending.delete(requestId)
  entry.controller.abort()
  return 'cancelled'
}

export function cancelPairingVerification(
  requestId: string,
  senderId: number,
  cancelToken: string | undefined
): PairingVerificationCancelResult {
  return cancelPairingVerificationEntry(
    requestId,
    senderId,
    (entry) =>
      typeof cancelToken === 'string' && cancelToken.length > 0 && entry.cancelToken === cancelToken
  )
}

/** Main-side cancellation when the originating window dies, even if it never supplied a token. */
export function cancelPairingVerificationOnSenderDestroyed(
  requestId: string,
  senderId: number
): PairingVerificationCancelResult {
  return cancelPairingVerificationEntry(requestId, senderId, () => true)
}
