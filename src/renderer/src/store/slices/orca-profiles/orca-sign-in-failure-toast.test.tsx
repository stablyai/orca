// @vitest-environment happy-dom
import { act, cleanup, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { Toaster, toast } from 'sonner'
import { useAppStore } from '@/store/index'
import { registerOrcaProfileAuthIpcBridge } from '@/components/orca-profiles/orca-profile-auth-ipc-bridge'
import type { OrcaProfileAuthStatus } from '../../../../../shared/orca-profiles/orca-profiles'

const REFUSAL = "Remove these bots' connectors or move the bots first: Bug investigation."
const RETRY_REFUSAL = 'Orca Cloud refused the sign-in.'
const signedOut: OrcaProfileAuthStatus = {
  activeProfileId: 'default',
  configured: true,
  state: 'local',
  persistence: 'none'
}
const failed = { status: 'failed', auth: signedOut, error: REFUSAL }
const connectCurrent = vi.fn()
const unsubs: (() => void)[] = []

beforeEach(() => {
  vi.useFakeTimers()
  render(<Toaster closeButton />)
  connectCurrent.mockReset().mockResolvedValue(failed)
  vi.stubGlobal('api', { orcaProfiles: { connectCurrent } })
  useAppStore.setState({ orcaProfileAuthStatus: null })
})

afterEach(() => {
  unsubs.splice(0).forEach((unsubscribe) => unsubscribe())
  act(() => toast.dismiss())
  cleanup()
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

// Why: sonner removes a toast over several frames and timers, each queued after React flushes.
function settle(): void {
  for (let step = 0; step < 5; step++) {
    act(() => vi.advanceTimersByTime(500))
  }
}

async function failSignIn(): Promise<void> {
  await act(() => useAppStore.getState().connectCurrentOrcaProfile())
}

it('keeps a refused sign-in reason on screen until the person is back from the browser', async () => {
  await failSignIn()
  await failSignIn()
  act(() => vi.advanceTimersByTime(60_000))
  settle()

  expect(screen.getAllByText(REFUSAL)).toHaveLength(1)
})

it('keeps a rejected sign-in request on screen until the person is back from the browser', async () => {
  connectCurrent.mockRejectedValue(new Error(RETRY_REFUSAL))
  await failSignIn()
  act(() => vi.advanceTimersByTime(60_000))
  settle()

  expect(screen.getByText(RETRY_REFUSAL)).toBeTruthy()
})

it('shows a retry that fails right after the previous refusal', async () => {
  await failSignIn()
  settle()
  let finishRetry: (result: typeof failed) => void = () => {}
  connectCurrent.mockReturnValueOnce(
    new Promise((resolve) => {
      finishRetry = resolve
    })
  )
  const retry = useAppStore.getState().connectCurrentOrcaProfile()
  act(() => vi.advanceTimersByTime(50))
  finishRetry({ ...failed, error: RETRY_REFUSAL })
  await act(() => retry)
  settle()

  expect(screen.getByText(RETRY_REFUSAL)).toBeTruthy()
})

it('clears the refusal when a retry ends without its own failure', async () => {
  await failSignIn()
  connectCurrent.mockResolvedValue({ status: 'cancelled', auth: signedOut })
  await failSignIn()
  settle()

  expect(screen.queryByText(REFUSAL)).toBeNull()
})

it('clears the refusal when the account connects by another route', async () => {
  registerOrcaProfileAuthIpcBridge(unsubs)
  await failSignIn()
  settle()
  expect(screen.getByText(REFUSAL)).toBeTruthy()

  act(() => {
    useAppStore.setState({ orcaProfileAuthStatus: { ...signedOut, state: 'connected' } })
  })
  settle()

  expect(screen.queryByText(REFUSAL)).toBeNull()
})

it('keeps a newer refusal when a superseded attempt ends later without its own failure', async () => {
  let finishFirst: (result: { status: 'cancelled'; auth: OrcaProfileAuthStatus }) => void = () => {}
  connectCurrent.mockReturnValueOnce(
    new Promise((resolve) => {
      finishFirst = resolve
    })
  )
  const first = useAppStore.getState().connectCurrentOrcaProfile()
  await failSignIn()
  finishFirst({ status: 'cancelled', auth: signedOut })
  await act(() => first)
  settle()

  expect(screen.getByText(REFUSAL)).toBeTruthy()
})
