// @vitest-environment happy-dom
import { cleanup, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { useWslStatusRecovery } from './use-refresh-on-host-contact'
import {
  resetWslStatusRefusalsForTests,
  trackWslStatusRead,
  trackedWslStatusRefusalCountForTests
} from './wsl-status-refusals'
import { wslDistroStoppedMessage } from '../../../../../../shared/remote-runtime/wsl-hosts/wsl-distro-not-running-refusal'

const listeners = new Set<(distro: string) => void>()
const onRunning = (distro: string): void => listeners.forEach((listener) => listener(distro))

beforeEach(() => {
  vi.stubGlobal('api', {
    preflight: {
      onWslDistroRunning: (listener: (distro: string) => void) => {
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

const stopped = (distro: string): Error => new Error(wslDistroStoppedMessage(distro))
const aborted = (): Error => Object.assign(new Error('aborted'), { name: 'AbortError' })

const WSL_A = '\\\\wsl.localhost\\orca-qa-f4\\home\\qa\\a'
const WSL_B = '\\\\wsl.localhost\\orca-qa-f4\\home\\qa\\b'
const UBUNTU = '\\\\wsl.localhost\\Ubuntu\\home\\qa\\c'
const NATIVE = 'C:\\Users\\qa\\proj'
const PATHS: Record<string, string> = { a: WSL_A, b: WSL_B, c: UBUNTU, n: NATIVE }

async function read(id: string, error: Error | null): Promise<void> {
  await trackWslStatusRead(id, PATHS[id], () =>
    error ? Promise.reject(error) : Promise.resolve()
  ).catch(() => {})
}

/** A read held open until the test settles it with an error, or null to answer. */
function readInFlight(id: string) {
  let settle: (error: Error | null) => void = () => {}
  const done = trackWslStatusRead(
    id,
    PATHS[id],
    () =>
      new Promise<void>((resolve, reject) => {
        settle = (error) => (error ? reject(error) : resolve())
      })
  ).catch(() => {})
  return { settle: (error: Error | null) => settle(error), done }
}

function observe(id: string) {
  const refreshNow = vi.fn()
  const hook = renderHook(() =>
    useWslStatusRecovery(id, { current: { refreshNow } }, { current: true })
  )
  return { refreshNow, hook }
}

it('re-reads a status once the WSL distro that refused it runs, however it started', async () => {
  const { refreshNow, hook } = observe('a')
  await read('a', stopped('orca-qa-f4'))

  onRunning('orca-qa-f4')
  expect(refreshNow).toHaveBeenCalledTimes(1)

  hook.unmount()
  expect(listeners.size).toBe(0)
})

it("re-reads only that distro's refused worktrees, not native ones or another distro's", async () => {
  const refused = observe('a')
  const sameDistroAnswered = observe('b')
  const otherDistro = observe('c')
  const native = observe('n')
  await read('a', stopped('orca-qa-f4'))
  await read('b', null)
  await read('c', stopped('Ubuntu'))
  await read('n', null)

  onRunning('orca-qa-f4')

  expect(refused.refreshNow).toHaveBeenCalledTimes(1)
  expect(sameDistroAnswered.refreshNow).not.toHaveBeenCalled()
  expect(otherDistro.refreshNow).not.toHaveBeenCalled()
  expect(native.refreshNow).not.toHaveBeenCalled()
})

it('forgets a refusal once a later read of that worktree answers', async () => {
  const { refreshNow } = observe('a')
  await read('a', stopped('orca-qa-f4'))
  await read('a', null)
  onRunning('orca-qa-f4')
  expect(refreshNow).not.toHaveBeenCalled()
})

it('keeps a refusal through an aborted read, which got no answer', async () => {
  const { refreshNow } = observe('a')
  await read('a', stopped('orca-qa-f4'))
  await read('a', aborted())
  onRunning('orca-qa-f4')
  expect(refreshNow).toHaveBeenCalledTimes(1)
})

it('re-reads when the refusing distro started while that read was in flight', async () => {
  const { refreshNow } = observe('n')
  const inFlight = readInFlight('n')
  onRunning('orca-qa-f4')
  expect(refreshNow).not.toHaveBeenCalled()
  inFlight.settle(stopped('orca-qa-f4'))
  await inFlight.done
  expect(refreshNow).toHaveBeenCalledTimes(1)
})

it("replays its own distro's mid-read signal after any failure, but not after an answer", async () => {
  const failed = observe('a')
  const answered = observe('b')
  const failing = readInFlight('a')
  const answering = readInFlight('b')
  onRunning('orca-qa-f4')
  failing.settle(new Error('The network path was not found.'))
  answering.settle(null)
  await Promise.all([failing.done, answering.done])
  expect(failed.refreshNow).toHaveBeenCalledTimes(1)
  expect(answered.refreshNow).not.toHaveBeenCalled()
})

it('keeps no refusal for a worktree no observer watches, or once its observer goes', async () => {
  await read('c', stopped('Ubuntu'))
  expect(trackedWslStatusRefusalCountForTests()).toBe(0)

  const { hook } = observe('a')
  await read('a', stopped('orca-qa-f4'))
  expect(trackedWslStatusRefusalCountForTests()).toBe(1)
  hook.unmount()
  expect(trackedWslStatusRefusalCountForTests()).toBe(0)
})
