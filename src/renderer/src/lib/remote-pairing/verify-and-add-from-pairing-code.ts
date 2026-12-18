import { createNonSecureContextUuid } from '../../../../shared/identifiers/non-secure-context-uuid'
import {
  cancelledPairingVerificationResult,
  type PairingVerificationStage,
  type VerifyAndAddRuntimeEnvironmentResult
} from '../../../../shared/remote-runtime/pairing/remote-pairing-verification'

type PairingVerificationApi = {
  verifyAndAddFromPairingCode: (
    args: {
      name: string
      pairingCode: string
      allowLoopback?: boolean
      requestId: string
    },
    options?: { onStage?: (stage: PairingVerificationStage) => void }
  ) => Promise<VerifyAndAddRuntimeEnvironmentResult>
  cancelVerifyAndAddFromPairingCode: (args: { requestId: string }) => Promise<boolean>
}

/** Keeps the AbortSignal in the renderer; the bridge only sees a request id and a callback. */
export async function verifyAndAddFromPairingCodeWithStages(
  api: PairingVerificationApi,
  args: { name: string; pairingCode: string; allowLoopback?: boolean },
  options: {
    signal: AbortSignal
    onStage?: (stage: PairingVerificationStage) => void
    requestId?: string
  }
): Promise<VerifyAndAddRuntimeEnvironmentResult> {
  const { signal, onStage } = options
  if (signal.aborted) {
    return cancelledPairingVerificationResult()
  }
  const requestId = options.requestId ?? createNonSecureContextUuid()
  const onAbort = (): void => {
    void api.cancelVerifyAndAddFromPairingCode({ requestId })
  }
  signal.addEventListener('abort', onAbort, { once: true })
  try {
    return await api.verifyAndAddFromPairingCode(
      { ...args, requestId },
      onStage ? { onStage } : undefined
    )
  } finally {
    signal.removeEventListener('abort', onAbort)
  }
}
