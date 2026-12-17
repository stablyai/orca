// @vitest-environment happy-dom
import { act, cleanup, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { Toaster, toast } from 'sonner'
import { useAppStore } from '@/store/index'
import { registerTopoProfileAuthIpcBridge } from '@/components/topo-profiles/topo-profile-auth-ipc-bridge'
import type { TopoProfileAuthStatus } from '../../../../../shared/topo-profiles/topo-profiles'

const REFUSAL = "Remove these bots' connectors or move the bots first: Bug investigation."
const RETRY_REFUSAL = 'Topo Cloud refused the sign-in.'
const signedOut: TopoProfileAuthStatus = {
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
  vi.stubGlobal('api', { topoProfiles: { connectCurrent } })
  useAppStore.setState({ topoProfileAuthStatus: null })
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
  await act(() => useAppStore.getState().connectCurrentTopoProfile())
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
  const retry = useAppStore.getState().connectCurrentTopoProfile()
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
  registerTopoProfileAuthIpcBridge(unsubs)
  await failSignIn()
  settle()
  expect(screen.getByText(REFUSAL)).toBeTruthy()

  act(() => {
    useAppStore.setState({ topoProfileAuthStatus: { ...signedOut, state: 'connected' } })
  })
  settle()

  expect(screen.queryByText(REFUSAL)).toBeNull()
})

it('keeps a newer refusal when a superseded attempt ends later without its own failure', async () => {
  let finishFirst: (result: { status: 'cancelled'; auth: TopoProfileAuthStatus }) => void = () => {}
  connectCurrent.mockReturnValueOnce(
    new Promise((resolve) => {
      finishFirst = resolve
    })
  )
  const first = useAppStore.getState().connectCurrentTopoProfile()
  await failSignIn()
  finishFirst({ status: 'cancelled', auth: signedOut })
  await act(() => first)
  settle()

  expect(screen.getByText(REFUSAL)).toBeTruthy()
})
