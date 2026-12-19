import { createNonSecureContextUuid } from '../../../../shared/identifiers/non-secure-context-uuid'
import type {
  PairingVerificationCancelResult,
  PairingVerificationStage,
  VerifyAndAddRuntimeEnvironmentResult
} from '../../../../shared/remote-runtime/pairing/remote-pairing-verification'

type PairingVerificationApi = {
  verifyAndAddFromPairingCode: (
    args: {
      name: string
      pairingCode: string
      allowLoopback?: boolean
      requestId: string
      cancelToken: string
    },
    options?: { onStage?: (stage: PairingVerificationStage) => void }
  ) => Promise<VerifyAndAddRuntimeEnvironmentResult>
  cancelVerifyAndAddFromPairingCode: (args: {
    requestId: string
    cancelToken: string
  }) => Promise<PairingVerificationCancelResult>
}

export type PairingVerificationSession = {
  requestId: string
  result: Promise<VerifyAndAddRuntimeEnvironmentResult>
  /** Cancels while reversible; `committed` means the save must be allowed to report its result. */
  cancel: () => Promise<PairingVerificationCancelResult>
}

/** Keeps cancellation in the renderer; the bridge only sees a request id and a callback. */
export function startPairingVerification(
  api: PairingVerificationApi,
  args: { name: string; pairingCode: string; allowLoopback?: boolean },
  options: {
    onStage?: (stage: PairingVerificationStage) => void
    requestId?: string
  } = {}
): PairingVerificationSession {
  const requestId = options.requestId ?? createNonSecureContextUuid()
  const cancelToken = createNonSecureContextUuid()
  const result = api.verifyAndAddFromPairingCode(
    { ...args, requestId, cancelToken },
    options.onStage ? { onStage: options.onStage } : undefined
  )
  let cancelPromise: Promise<PairingVerificationCancelResult> | null = null
  return {
    requestId,
    result,
    cancel: () => {
      cancelPromise ??= api.cancelVerifyAndAddFromPairingCode({ requestId, cancelToken })
      return cancelPromise
    }
  }
}
