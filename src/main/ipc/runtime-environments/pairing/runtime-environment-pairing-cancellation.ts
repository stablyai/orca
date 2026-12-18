// In-flight verify-and-add requests, so a dialog's Cancel can abort the dial and ticket exchange by request id.
import type { PairingVerificationStage } from '../../../../shared/remote-runtime/pairing/remote-pairing-verification'

type PendingVerification = {
  controller: AbortController
  onStage?: (stage: PairingVerificationStage) => void
}

const pending = new Map<string, PendingVerification>()

export function beginPairingVerification(
  requestId: string | undefined,
  onStage?: (stage: PairingVerificationStage) => void
): {
  signal?: AbortSignal
  reportStage: (stage: PairingVerificationStage) => void
  end: () => void
} {
  if (!requestId) {
    return { reportStage: (stage) => onStage?.(stage), end: () => {} }
  }
  const controller = new AbortController()
  pending.set(requestId, { controller, onStage })
  return {
    signal: controller.signal,
    reportStage: (stage) => {
      if (!controller.signal.aborted) {
        onStage?.(stage)
      }
    },
    end: () => {
      if (pending.get(requestId)?.controller === controller) {
        pending.delete(requestId)
      }
    }
  }
}

export function cancelPairingVerification(requestId: string): boolean {
  const entry = pending.get(requestId)
  if (!entry) {
    return false
  }
  pending.delete(requestId)
  entry.controller.abort()
  return true
}
