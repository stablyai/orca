import { describe, expect, it, vi } from 'vitest'
import {
  cancelledPairingVerificationResult,
  type PairingVerificationCancelResult,
  type PairingVerificationStage,
  type VerifyAndAddRuntimeEnvironmentResult
} from '#shared/remote-runtime/pairing/remote-pairing-verification'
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
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the copy keeps the own enumerable properties the bridge preserves.
  return copy as T
}

describe('startPairingVerification', () => {
  it('cancels by request id, memoizes the outcome, and keeps cancellation objects out of bridge arguments', async () => {
    const stages: string[] = []
    let seenRequestId = ''
    let seenCancelToken = ''
    let settle: (result: VerifyAndAddRuntimeEnvironmentResult) => void = () => {}
    const verify = vi.fn(
      (
        args: {
          name: string
          pairingCode: string
          allowLoopback?: boolean
          requestId: string
          cancelToken: string
        },
        options?: { onStage?: (stage: PairingVerificationStage) => void }
      ): Promise<VerifyAndAddRuntimeEnvironmentResult> => {
        const bridgedArgs = copyAcrossContextBridge(args)
        const bridgedOptions = copyAcrossContextBridge(options)
        seenRequestId = bridgedArgs.requestId
        seenCancelToken = bridgedArgs.cancelToken
        expect(bridgedArgs).not.toHaveProperty('signal')
        expect(typeof bridgedArgs.cancelToken).toBe('string')
        expect(bridgedArgs.cancelToken.length).toBeGreaterThan(0)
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
    expect(cancel).toHaveBeenCalledWith({
      requestId: 'req-1',
      cancelToken: seenCancelToken
    })

    settle({ ok: false, kind: 'cancelled', message: 'Cancelled.' })
    await expect(session.result).resolves.toMatchObject({ ok: false, kind: 'cancelled' })
  })

  it('gives each session a fresh cancel token even when the request id is reused', async () => {
    const seen: { requestId: string; cancelToken: string }[] = []
    const verify = vi.fn(async (args: { requestId: string; cancelToken: string }) => {
      seen.push({ requestId: args.requestId, cancelToken: args.cancelToken })
      return cancelledPairingVerificationResult()
    })
    const cancel = vi.fn(async (): Promise<PairingVerificationCancelResult> => 'not-found')

    const first = startPairingVerification(
      { verifyAndAddFromPairingCode: verify, cancelVerifyAndAddFromPairingCode: cancel },
      { name: 'Office', pairingCode: 'orca://pair?code=x' },
      { requestId: 'req-same' }
    )
    const second = startPairingVerification(
      { verifyAndAddFromPairingCode: verify, cancelVerifyAndAddFromPairingCode: cancel },
      { name: 'Office', pairingCode: 'orca://pair?code=x' },
      { requestId: 'req-same' }
    )
    await Promise.all([first.result, second.result])

    expect(seen.map((entry) => entry.requestId)).toEqual(['req-same', 'req-same'])
    expect(seen[0]?.cancelToken).not.toBe(seen[1]?.cancelToken)
    await first.cancel()
    expect(cancel).toHaveBeenCalledWith({
      requestId: 'req-same',
      cancelToken: seen[0]?.cancelToken
    })
  })
})
