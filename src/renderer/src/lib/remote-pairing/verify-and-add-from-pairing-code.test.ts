import { describe, expect, it, vi } from 'vitest'
import type {
  PairingVerificationCancelResult,
  PairingVerificationStage,
  VerifyAndAddRuntimeEnvironmentResult
} from '../../../../shared/remote-runtime/pairing/remote-pairing-verification'
import { startPairingVerification } from './verify-and-add-from-pairing-code'

// Electron's contextBridge copies own enumerable properties; an AbortSignal arrives as {}.
function copyAcrossContextBridge<T>(value: T): T {
  if (typeof value === 'function') {
    return value
  }
  if (value === null || typeof value !== 'object') {
    return value
  }
  const copy: Record<string, unknown> = {}
  for (const [key, nested] of Object.entries(value)) {
    copy[key] = copyAcrossContextBridge(nested)
  }
  return copy as T
}

describe('startPairingVerification', () => {
  it('cancels by request id, memoizes the outcome, and keeps cancellation objects out of bridge arguments', async () => {
    const stages: string[] = []
    let seenRequestId = ''
    let settle: (result: VerifyAndAddRuntimeEnvironmentResult) => void = () => {}
    const verify = vi.fn(
      (
        args: {
          name: string
          pairingCode: string
          allowLoopback?: boolean
          requestId: string
        },
        options?: { onStage?: (stage: PairingVerificationStage) => void }
      ): Promise<VerifyAndAddRuntimeEnvironmentResult> => {
        const bridgedArgs = copyAcrossContextBridge(args)
        const bridgedOptions = copyAcrossContextBridge(options)
        seenRequestId = bridgedArgs.requestId
        expect(bridgedArgs).not.toHaveProperty('signal')
        expect(bridgedOptions).not.toHaveProperty('signal')
        expect(typeof bridgedOptions?.onStage).toBe('function')
        bridgedOptions?.onStage?.('verifying')
        return new Promise<VerifyAndAddRuntimeEnvironmentResult>((resolve) => {
          settle = resolve
        })
      }
    )
    const cancel = vi.fn(async (): Promise<PairingVerificationCancelResult> => 'committed')

    const session = startPairingVerification(
      { verifyAndAddFromPairingCode: verify, cancelVerifyAndAddFromPairingCode: cancel },
      { name: 'Office', pairingCode: 'orca://pair?code=x' },
      { onStage: (stage) => stages.push(stage), requestId: 'req-1' }
    )

    expect(session.requestId).toBe('req-1')
    expect(seenRequestId).toBe('req-1')
    expect(stages).toEqual(['verifying'])
    const firstCancel = session.cancel()
    const secondCancel = session.cancel()
    await expect(firstCancel).resolves.toBe('committed')
    await expect(secondCancel).resolves.toBe('committed')
    expect(cancel).toHaveBeenCalledTimes(1)
    expect(cancel).toHaveBeenCalledWith({ requestId: 'req-1' })

    settle({ ok: false, kind: 'cancelled', message: 'Cancelled.' })
    await expect(session.result).resolves.toMatchObject({ ok: false, kind: 'cancelled' })
  })
})
