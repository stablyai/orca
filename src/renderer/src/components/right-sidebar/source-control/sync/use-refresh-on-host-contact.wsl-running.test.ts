// @vitest-environment happy-dom
import { cleanup, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { useRefreshOnHostContact } from './use-refresh-on-host-contact'
import {
  resetWslStatusRefusalsForTests,
  trackWslStatusRead,
  trackedWslStatusRefusalCountForTests
} from './wsl-status-refusals'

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

async function read(id: string, error: Error | null): Promise<void> {
  await trackWslStatusRead(id, () => (error ? Promise.reject(error) : Promise.resolve())).catch(
    () => {}
  )
}

/** A read held open until the test settles it with an error, or null to answer. */
function readInFlight(id: string) {
  let settle: (error: Error | null) => void = () => {}
  const done = trackWslStatusRead(
    id,
    () =>
      new Promise<void>((resolve, reject) => {
        settle = (error) => (error ? reject(error) : resolve())
      })
  ).catch(() => {})
  return { settle: (error: Error | null) => settle(error), done }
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
  const { refreshNow, hook } = observe('a', WSL_A)
  await read('a', stopped('orca-qa-f4'))

  onRunning('orca-qa-f4')
  expect(refreshNow).toHaveBeenCalledTimes(1)

  hook.unmount()
  expect(listeners.size).toBe(0)
})

it("re-reads only that distro's refused worktrees, not native ones or another distro's", async () => {
  const refused = observe('a', WSL_A)
  const sameDistroAnswered = observe('b', WSL_B)
  const otherDistro = observe('c', UBUNTU)
  const native = observe('n', NATIVE)
  await read('a', stopped('orca-qa-f4'))
  await read('b', null)
  await read('c', stopped('Ubuntu'))
  await read('n', null)

  onRunning('ORCA-QA-F4')

  expect(refused.refreshNow).toHaveBeenCalledTimes(1)
  expect(sameDistroAnswered.refreshNow).not.toHaveBeenCalled()
  expect(otherDistro.refreshNow).not.toHaveBeenCalled()
  expect(native.refreshNow).not.toHaveBeenCalled()
})

it('forgets a refusal once a later read of that worktree answers', async () => {
  const { refreshNow } = observe('a', WSL_A)
  await read('a', stopped('orca-qa-f4'))
  await read('a', null)
  onRunning('orca-qa-f4')
  expect(refreshNow).not.toHaveBeenCalled()
})

it('re-reads when the refusing distro started while that read was in flight', async () => {
  const { refreshNow } = observe('a', NATIVE)
  const read = readInFlight('a')
  onRunning('orca-qa-f4')
  expect(refreshNow).not.toHaveBeenCalled()
  read.settle(stopped('orca-qa-f4'))
  await read.done
  expect(refreshNow).toHaveBeenCalledTimes(1)
})

it("replays its own distro's mid-read signal after any failure, but not after an answer", async () => {
  const failed = observe('a', WSL_A)
  const answered = observe('b', WSL_B)
  const failing = readInFlight('a')
  const answering = readInFlight('b')
  onRunning('orca-qa-f4')
  failing.settle(new Error('The network path was not found.'))
  answering.settle(null)
  await Promise.all([failing.done, answering.done])
  expect(failed.refreshNow).toHaveBeenCalledTimes(1)
  expect(answered.refreshNow).not.toHaveBeenCalled()
})

it('keeps no refusal for a worktree no local observer watches, or once its observer goes', async () => {
  await read('remote', stopped('orca-qa-f4'))
  expect(trackedWslStatusRefusalCountForTests()).toBe(0)

  const { hook } = observe('a', WSL_A)
  await read('a', stopped('orca-qa-f4'))
  expect(trackedWslStatusRefusalCountForTests()).toBe(1)
  hook.unmount()
  expect(trackedWslStatusRefusalCountForTests()).toBe(0)
})

it('keeps re-reading only WSL-path worktrees when the signal names no distro (an older main)', () => {
  const wsl = observe('a', WSL_A)
  const native = observe('n', NATIVE)
  onRunning(undefined)
  expect(wsl.refreshNow).toHaveBeenCalledTimes(1)
  expect(native.refreshNow).not.toHaveBeenCalled()
})
