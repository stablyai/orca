// @vitest-environment happy-dom
import { cleanup, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { useRefreshOnHostContact } from './use-refresh-on-host-contact'
import { resetWslStatusRefusalsForTests, trackWslStatusRead } from './wsl-status-refusals'

// Unknown payloads: an older main may send none.
const listeners = new Set<(distro: unknown) => void>()
const onRunning = (distro: unknown): void => listeners.forEach((listener) => listener(distro))

beforeEach(() => {
  vi.stubGlobal('api', {
    preflight: {
      onWslDistroRunning: (listener: (distro: unknown) => void) => {
        listeners.add(listener)
        return () => listeners.delete(listener)
      }
    }
  })
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  listeners.clear()
  resetWslStatusRefusalsForTests()
})

const stopped = (distro: string) =>
  new Error(`WSL distro '${distro}' is not running. Retry, or open a terminal in it, to start it.`)

async function read(id: string, path: string, error: Error | null): Promise<void> {
  await trackWslStatusRead(id, path, () =>
    error ? Promise.reject(error) : Promise.resolve()
  ).catch(() => {})
}

function observe(id: string, path: string) {
  const refreshNow = vi.fn()
  const hook = renderHook(() =>
    useRefreshOnHostContact('local', { current: { refreshNow } }, { current: true }, id, path)
  )
  return { refreshNow, hook }
}

const WSL_A = '\\\\wsl.localhost\\orca-qa-f4\\home\\qa\\a'
const WSL_B = '\\\\wsl.localhost\\orca-qa-f4\\home\\qa\\b'
const UBUNTU = '\\\\wsl.localhost\\Ubuntu\\home\\qa\\c'
const NATIVE = 'C:\\Users\\qa\\proj'

it('re-reads a local status once the WSL distro that refused it runs, however it started', async () => {
  await read('a', WSL_A, stopped('orca-qa-f4'))
  const { refreshNow, hook } = observe('a', WSL_A)

  onRunning('orca-qa-f4')
  expect(refreshNow).toHaveBeenCalledTimes(1)

  hook.unmount()
  expect(listeners.size).toBe(0)
})

it("re-reads only that distro's refused worktrees, not native ones or another distro's", async () => {
  await read('a', WSL_A, stopped('orca-qa-f4'))
  await read('b', WSL_B, null)
  await read('c', UBUNTU, stopped('Ubuntu'))
  await read('n', NATIVE, null)
  const refused = observe('a', WSL_A)
  const sameDistroAnswered = observe('b', WSL_B)
  const otherDistro = observe('c', UBUNTU)
  const native = observe('n', NATIVE)

  onRunning('ORCA-QA-F4')

  expect(refused.refreshNow).toHaveBeenCalledTimes(1)
  expect(sameDistroAnswered.refreshNow).not.toHaveBeenCalled()
  expect(otherDistro.refreshNow).not.toHaveBeenCalled()
  expect(native.refreshNow).not.toHaveBeenCalled()
})

it('forgets a refusal once a later read of that worktree answers', async () => {
  await read('a', WSL_A, stopped('orca-qa-f4'))
  await read('a', WSL_A, null)
  const { refreshNow } = observe('a', WSL_A)
  onRunning('orca-qa-f4')
  expect(refreshNow).not.toHaveBeenCalled()
})

it('re-reads when the refusing distro started while that read was in flight', async () => {
  const { refreshNow } = observe('a', WSL_A)
  let refuse: (error: Error) => void = () => {}
  const inFlight = trackWslStatusRead(
    'a',
    WSL_A,
    () => new Promise<void>((_resolve, reject) => (refuse = reject))
  ).catch(() => {})
  onRunning('orca-qa-f4')
  expect(refreshNow).not.toHaveBeenCalled()
  refuse(stopped('orca-qa-f4'))
  await inFlight
  expect(refreshNow).toHaveBeenCalledTimes(1)
})

it('keeps re-reading only WSL-path worktrees when the signal names no distro (an older main)', () => {
  const wsl = observe('a', WSL_A)
  const native = observe('n', NATIVE)
  onRunning(undefined)
  expect(wsl.refreshNow).toHaveBeenCalledTimes(1)
  expect(native.refreshNow).not.toHaveBeenCalled()
})
