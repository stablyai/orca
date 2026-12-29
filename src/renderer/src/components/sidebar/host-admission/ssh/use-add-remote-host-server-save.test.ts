// @vitest-environment happy-dom
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { toast } from 'sonner'
import { encodePairingOffer } from '#shared/remote-runtime/pairing/pairing'
import { parseHostAccessLink } from '#shared/remote-runtime/pairing/remote-pairing-address'
import type {
  PairingVerificationCancelResult,
  VerifyAndAddRuntimeEnvironmentResult
} from '#shared/remote-runtime/pairing/remote-pairing-verification'
import { useAddRemoteHostServerSave } from './use-add-remote-host-server-save'

const storeActions = vi.hoisted(() => ({
  setRuntimeEnvironments: vi.fn(),
  readRuntimeHostStatusSnapshots: vi.fn(async () => {})
}))

vi.mock('@/i18n/use-translate', () => ({
  useTranslate: () => (_key: string, fallback: string) => fallback
}))
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }))
vi.mock('@/store/actions', () => ({ appStoreActions: storeActions }))

const pairingCode = encodePairingOffer({
  v: 2,
  endpoint: 'ws://192.168.1.25:41000/runtime',
  deviceToken: 'pairing-token',
  publicKeyB64: Buffer.alloc(32, 7).toString('base64'),
  scope: 'runtime'
})
const parsedServerLink = parseHostAccessLink(pairingCode)
if (!parsedServerLink.ok) {
  throw new Error('Expected a valid pairing link fixture')
}

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((settle) => {
    resolve = settle
  })
  return { promise, resolve }
}

function stubPairingApi(
  verifyResult: Promise<VerifyAndAddRuntimeEnvironmentResult>,
  cancelResult: PairingVerificationCancelResult
) {
  const api = {
    runtimeEnvironments: {
      verifyAndAddFromPairingCode: vi.fn(() => verifyResult),
      cancelVerifyAndAddFromPairingCode: vi.fn(async () => cancelResult),
      list: vi.fn(async () => [])
    }
  }
  vi.stubGlobal('api', api)
  return api
}

function renderServerSave() {
  const reset = vi.fn()
  const close = vi.fn()
  const { result, unmount } = renderHook(() =>
    useAddRemoteHostServerSave({
      serverName: 'Office',
      pairingCode,
      allowLoopback: false,
      parsedServerLink,
      reset,
      close
    })
  )
  return { result, reset, close, unmount }
}

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  vi.clearAllMocks()
})

describe('useAddRemoteHostServerSave cancellation', () => {
  it('keeps a committed save open and reports its result instead of closing silently', async () => {
    const verify = deferred<VerifyAndAddRuntimeEnvironmentResult>()
    const api = stubPairingApi(verify.promise, 'committed')
    const { result, reset, close } = renderServerSave()

    let savePromise!: Promise<void>
    act(() => {
      savePromise = result.current.save()
    })
    expect(result.current.stage).toBe('verifying')

    let outcome: PairingVerificationCancelResult | null = null
    await act(async () => {
      outcome = await result.current.cancel()
    })
    expect(outcome).toBe('committed')
    expect(result.current.stage).toBe('verifying')
    expect(api.runtimeEnvironments.cancelVerifyAndAddFromPairingCode).toHaveBeenCalledTimes(1)

    await act(async () => {
      verify.resolve({
        ok: true,
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the hook reads only name and updatedExisting from the result.
        environment: { id: 'env-1', name: 'Office' } as never,
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the hook does not read runtimeStatus.
        runtimeStatus: {} as never
      })
      await savePromise
    })
    expect(toast.success).toHaveBeenCalledWith('Remote server added.')
    expect(reset).toHaveBeenCalled()
    expect(close).toHaveBeenCalled()
    expect(result.current.stage).toBeNull()
  })

  it('closes and ignores the result when cancellation is accepted', async () => {
    const verify = deferred<VerifyAndAddRuntimeEnvironmentResult>()
    stubPairingApi(verify.promise, 'cancelled')
    const { result, reset, close } = renderServerSave()

    let savePromise!: Promise<void>
    act(() => {
      savePromise = result.current.save()
    })
    let outcome: PairingVerificationCancelResult | null = null
    await act(async () => {
      outcome = await result.current.cancel()
    })
    expect(outcome).toBe('cancelled')
    expect(result.current.stage).toBeNull()

    await act(async () => {
      verify.resolve({ ok: false, kind: 'cancelled', message: 'Cancelled.' })
      await savePromise
    })
    expect(toast.success).not.toHaveBeenCalled()
    expect(reset).not.toHaveBeenCalled()
    expect(close).not.toHaveBeenCalled()
  })

  it('cancels an in-flight save on unmount', async () => {
    const verify = deferred<VerifyAndAddRuntimeEnvironmentResult>()
    const api = stubPairingApi(verify.promise, 'cancelled')
    const { result, unmount } = renderServerSave()

    let savePromise!: Promise<void>
    act(() => {
      savePromise = result.current.save()
    })
    unmount()
    expect(api.runtimeEnvironments.cancelVerifyAndAddFromPairingCode).toHaveBeenCalledTimes(1)
    verify.resolve({ ok: false, kind: 'cancelled', message: 'Cancelled.' })
    await savePromise
    expect(toast.success).not.toHaveBeenCalled()
  })
})
