// @vitest-environment happy-dom
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { toast } from 'sonner'
import type {
  PairingVerificationCancelResult,
  VerifyAndAddRuntimeEnvironmentResult
} from '#shared/remote-runtime/pairing/remote-pairing-verification'
import { useRuntimeEnvironmentMutationActions } from './use-runtime-environment-mutation-actions'

vi.mock('@/i18n/use-translate', () => ({
  useTranslate: () => (_key: string, fallback: string) => fallback
}))
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }))
vi.mock('@/store/index', () => ({
  useAppStore: { getState: () => ({ runtimeEnvironments: [] }) }
}))
vi.mock('./use-runtime-environment-catalog', () => ({
  forgetCachedRuntimeHostDetails: vi.fn()
}))
vi.mock('../../../sidebar/host-lifecycle/wsl-host-removal', () => ({
  warnWslHostServerStop: vi.fn(() => false)
}))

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
      cancelVerifyAndAddFromPairingCode: vi.fn(async () => cancelResult)
    }
  }
  vi.stubGlobal('api', api)
  return api
}

function renderMutationActions() {
  const mountedRef = { current: true }
  const setAddServerFormOpen = vi.fn()
  const loadEnvironments = vi.fn(async () => {})
  const { result, unmount } = renderHook(() =>
    useRuntimeEnvironmentMutationActions({
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the hook reads only activeRuntimeEnvironmentId from settings.
      settings: { activeRuntimeEnvironmentId: null } as never,
      mountedRef,
      setAddServerFormOpen,
      loadEnvironments
    })
  )
  return { result, setAddServerFormOpen, loadEnvironments, unmount }
}

function fillAndSubmit(result: {
  current: ReturnType<typeof useRuntimeEnvironmentMutationActions>
}): Promise<void> {
  act(() => {
    result.current.setName('Office')
    result.current.setPairingCode('orca://pair?code=x')
  })
  let savePromise!: Promise<void>
  act(() => {
    savePromise = result.current.addEnvironment(false)
  })
  return savePromise
}

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  vi.clearAllMocks()
})

describe('useRuntimeEnvironmentMutationActions cancellation', () => {
  it('keeps a committed save open and reports its result instead of closing silently', async () => {
    const verify = deferred<VerifyAndAddRuntimeEnvironmentResult>()
    stubPairingApi(verify.promise, 'committed')
    const { result, setAddServerFormOpen, loadEnvironments } = renderMutationActions()

    const savePromise = fillAndSubmit(result)
    expect(result.current.saveStage).toBe('verifying')

    act(() => {
      result.current.closeAddServerForm()
    })
    await act(async () => {
      await Promise.resolve()
    })
    expect(result.current.saveStage).toBe('verifying')
    expect(setAddServerFormOpen).not.toHaveBeenCalled()

    await act(async () => {
      verify.resolve({
        ok: true,
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the hook reads only id and name from the saved environment.
        environment: { id: 'env-1', name: 'Office' } as never,
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the hook forwards runtimeStatus to loadEnvironments without reading it.
        runtimeStatus: {} as never
      })
      await savePromise
    })
    expect(loadEnvironments).toHaveBeenCalledWith({
      environmentId: 'env-1',
      runtimeStatus: {}
    })
    expect(toast.success).toHaveBeenCalled()
    expect(setAddServerFormOpen).toHaveBeenCalledWith(false)
    expect(result.current.saveStage).toBeNull()
  })

  it('closes the form and ignores the result when cancellation is accepted', async () => {
    const verify = deferred<VerifyAndAddRuntimeEnvironmentResult>()
    stubPairingApi(verify.promise, 'cancelled')
    const { result, setAddServerFormOpen, loadEnvironments } = renderMutationActions()

    const savePromise = fillAndSubmit(result)
    act(() => {
      result.current.closeAddServerForm()
    })
    await act(async () => {
      await Promise.resolve()
      await Promise.resolve()
    })
    expect(result.current.saveStage).toBeNull()
    expect(setAddServerFormOpen).toHaveBeenCalledWith(false)

    await act(async () => {
      verify.resolve({
        ok: true,
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the hook reads only id and name from the saved environment.
        environment: { id: 'env-1', name: 'Office' } as never,
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the hook forwards runtimeStatus to loadEnvironments without reading it.
        runtimeStatus: {} as never
      })
      await savePromise
    })
    expect(loadEnvironments).not.toHaveBeenCalled()
    expect(toast.success).not.toHaveBeenCalled()
  })

  it('cancels an in-flight save on unmount', async () => {
    const verify = deferred<VerifyAndAddRuntimeEnvironmentResult>()
    const api = stubPairingApi(verify.promise, 'cancelled')
    const { result, loadEnvironments, unmount } = renderMutationActions()

    const savePromise = fillAndSubmit(result)
    unmount()
    expect(api.runtimeEnvironments.cancelVerifyAndAddFromPairingCode).toHaveBeenCalledTimes(1)
    verify.resolve({
      ok: true,
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the hook reads only id and name from the saved environment.
      environment: { id: 'env-1', name: 'Office' } as never,
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the hook forwards runtimeStatus to loadEnvironments without reading it.
      runtimeStatus: {} as never
    })
    await savePromise
    expect(loadEnvironments).not.toHaveBeenCalled()
    expect(toast.success).not.toHaveBeenCalled()
  })
})
