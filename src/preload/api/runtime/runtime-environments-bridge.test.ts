import { beforeEach, describe, expect, it, vi } from 'vitest'

const ipc = vi.hoisted(() => ({
  invoke: vi.fn(),
  on: vi.fn(),
  removeListener: vi.fn(),
  send: vi.fn()
}))
vi.mock('electron', () => ({ ipcRenderer: ipc }))

import {
  PAIRING_VERIFICATION_CANCEL_CHANNEL,
  PAIRING_VERIFICATION_STAGE_CHANNEL
} from '#shared/remote-runtime/pairing/remote-pairing-verification'
import { runtimeEnvironmentsApi } from './runtime-environments-bridge'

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

describe('runtimeEnvironmentsApi pairing verification over contextBridge', () => {
  beforeEach(() => {
    ipc.invoke.mockReset()
    ipc.on.mockReset()
    ipc.removeListener.mockReset()
  })

  it('verifies and cancels by request id without crossing an AbortSignal', async () => {
    let settle: (value: unknown) => void = () => {}
    ipc.invoke.mockImplementation((channel: string) => {
      if (channel === 'runtimeEnvironments:verifyAndAddFromPairingCode') {
        return new Promise((resolve) => {
          settle = resolve
        })
      }
      return Promise.resolve('cancelled')
    })
    const stages: string[] = []
    const pending = runtimeEnvironmentsApi.verifyAndAddFromPairingCode(
      copyAcrossContextBridge({
        name: 'Office',
        pairingCode: 'orca://pair?code=x',
        requestId: 'req-1',
        cancelToken: 'tok-1'
      }),
      copyAcrossContextBridge({ onStage: (stage: string) => stages.push(stage) })
    )
    expect(ipc.on).toHaveBeenCalledWith(PAIRING_VERIFICATION_STAGE_CHANNEL, expect.any(Function))
    expect(ipc.invoke).toHaveBeenCalledWith('runtimeEnvironments:verifyAndAddFromPairingCode', {
      name: 'Office',
      pairingCode: 'orca://pair?code=x',
      requestId: 'req-1',
      cancelToken: 'tok-1'
    })

    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the bridge registers its stage listener with this signature.
    const listener = ipc.on.mock.calls[0][1] as (event: unknown, payload: unknown) => void
    listener({}, { requestId: 'other', stage: 'saving' })
    listener({}, { requestId: 'req-1', stage: 'saving' })
    expect(stages).toEqual(['saving'])

    await expect(
      runtimeEnvironmentsApi.cancelVerifyAndAddFromPairingCode(
        copyAcrossContextBridge({ requestId: 'req-1', cancelToken: 'tok-1' })
      )
    ).resolves.toBe('cancelled')
    expect(ipc.invoke).toHaveBeenCalledWith(PAIRING_VERIFICATION_CANCEL_CHANNEL, {
      requestId: 'req-1',
      cancelToken: 'tok-1'
    })

    settle({ ok: false, kind: 'cancelled', message: 'Cancelled.' })
    await pending
    expect(ipc.removeListener).toHaveBeenCalledWith(PAIRING_VERIFICATION_STAGE_CHANNEL, listener)
  })

  it('removes the stage listener when the invoke rejects', async () => {
    ipc.invoke.mockRejectedValueOnce(new Error('ipc failed'))
    await expect(
      runtimeEnvironmentsApi.verifyAndAddFromPairingCode(
        { name: 'Office', pairingCode: 'orca://pair?code=x', requestId: 'req-2' },
        { onStage: () => {} }
      )
    ).rejects.toThrow('ipc failed')
    expect(ipc.removeListener).toHaveBeenCalledWith(
      PAIRING_VERIFICATION_STAGE_CHANNEL,
      expect.any(Function)
    )
  })
})
