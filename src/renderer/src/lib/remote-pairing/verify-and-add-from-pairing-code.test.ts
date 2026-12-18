import { describe, expect, it, vi } from 'vitest'
import {
  cancelledPairingVerificationResult,
  type PairingVerificationStage,
  type VerifyAndAddRuntimeEnvironmentResult
} from '../../../../shared/remote-runtime/pairing/remote-pairing-verification'
import { verifyAndAddFromPairingCodeWithStages } from './verify-and-add-from-pairing-code'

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

describe('verifyAndAddFromPairingCodeWithStages', () => {
  it('cancels by request id and keeps the AbortSignal out of the bridge arguments', async () => {
    const controller = new AbortController()
    const stages: string[] = []
    const cancel = vi.fn(async () => true)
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
        expect(bridgedOptions).not.toHaveProperty('signal')
        expect(typeof bridgedOptions?.onStage).toBe('function')
        bridgedOptions?.onStage?.('verifying')
        return new Promise<VerifyAndAddRuntimeEnvironmentResult>((resolve) => {
          settle = resolve
        })
      }
    )

    const pending = verifyAndAddFromPairingCodeWithStages(
      { verifyAndAddFromPairingCode: verify, cancelVerifyAndAddFromPairingCode: cancel },
      { name: 'Office', pairingCode: 'orca://pair?code=x' },
      { signal: controller.signal, onStage: (stage) => stages.push(stage), requestId: 'req-1' }
    )

    expect(seenRequestId).toBe('req-1')
    expect(stages).toEqual(['verifying'])
    controller.abort()
    expect(cancel).toHaveBeenCalledWith({ requestId: 'req-1' })
    settle(cancelledPairingVerificationResult())
    await expect(pending).resolves.toMatchObject({ ok: false, kind: 'cancelled' })
  })

  it('returns cancelled before invoking IPC when the signal is already aborted', async () => {
    const controller = new AbortController()
    controller.abort()
    const verify = vi.fn(async () => cancelledPairingVerificationResult())
    const cancel = vi.fn(async () => true)
    const result = await verifyAndAddFromPairingCodeWithStages(
      { verifyAndAddFromPairingCode: verify, cancelVerifyAndAddFromPairingCode: cancel },
      { name: 'Office', pairingCode: 'orca://pair?code=x' },
      { signal: controller.signal }
    )
    expect(result).toMatchObject({ ok: false, kind: 'cancelled' })
    expect(verify).not.toHaveBeenCalled()
    expect(cancel).not.toHaveBeenCalled()
  })

  it('removes its abort listener once verification settles', async () => {
    const controller = new AbortController()
    const verify = vi.fn(async () => cancelledPairingVerificationResult())
    const cancel = vi.fn(async () => true)
    await verifyAndAddFromPairingCodeWithStages(
      { verifyAndAddFromPairingCode: verify, cancelVerifyAndAddFromPairingCode: cancel },
      { name: 'Office', pairingCode: 'orca://pair?code=x' },
      { signal: controller.signal }
    )
    controller.abort()
    expect(cancel).not.toHaveBeenCalled()
  })
})
