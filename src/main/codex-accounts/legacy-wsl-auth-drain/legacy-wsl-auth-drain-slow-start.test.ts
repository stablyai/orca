import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { WslResult, WslSpec } from '../../wsl/execution/wsl-runner'

// Each wsl.exe takes `startMs` to reach the guest, then answers; an abort ends it early.
let startMs = 0
let answers: Partial<WslResult>[] = []
let running = 0
vi.mock('../../wsl/execution/wsl-runner', () => ({
  runWslProcess: ({ signal, onStderr }: WslSpec) =>
    new Promise((resolve) => {
      running++
      const end = (result: Partial<WslResult>): void => {
        running--
        resolve({ code: null, stdout: '', stderr: '', timedOut: false, ...result })
      }
      const timer = setTimeout(() => {
        const answer = answers.shift() ?? {}
        if (answer.code !== -1) {
          onStderr?.('ORCA_WSL_STEP_STARTED\n')
        }
        end(answer)
      }, startMs)
      signal?.addEventListener('abort', () => {
        clearTimeout(timer)
        end({})
      })
    })
}))

const { startLegacyWslRuntimeAuthDrain } = await import('./legacy-wsl-runtime-auth-drain')
const { LEGACY_HOME_ABSENT_EXIT } = await import('./legacy-wsl-runtime-auth-drain-exit-codes')

type Waiter = NonNullable<
  NonNullable<Parameters<typeof startLegacyWslRuntimeAuthDrain>[1]>['slowStartWaiter']
>
const launch = (distro: string, slowStartWaiter?: Waiter): Promise<string> =>
  startLegacyWslRuntimeAuthDrain(
    {
      distro,
      guestHomeLinuxPath: '/home/dev',
      legacyPanePresent: false,
      resolveDestination: () => null
    },
    { throwOnFailure: true, slowStartWaiter }
  ).then(
    () => 'launched',
    (error: Error) => error.message
  )

beforeEach(() => vi.useFakeTimers())
afterEach(() => vi.useRealTimers())

it('waits out a slow start only for a terminal, and refuses everyone else after 5 s', async () => {
  startMs = 30_000
  answers = [{ code: LEGACY_HOME_ABSENT_EXIT }, { code: 0 }]
  const ended = vi.fn()
  const terminal = launch('slow', () => ended)
  const background = launch('slow')

  await vi.advanceTimersByTimeAsync(5_000)
  await expect(background).resolves.toBe('Legacy WSL auth drain inspect failed (timeout)')
  expect(ended).not.toHaveBeenCalled()
  await vi.advanceTimersByTimeAsync(55_000)
  await expect(terminal).resolves.toBe('launched')
  expect(ended).toHaveBeenCalledOnce()
})

it('never launches when wsl.exe gives up late without running the inspect', async () => {
  startMs = 8_000
  answers = [{ code: -1 }]
  const terminal = launch('late-failure', () => () => {})

  await vi.advanceTimersByTimeAsync(8_000)
  await expect(terminal).resolves.toBe('Legacy WSL auth drain inspect failed (exit -1)')
})

it('ends wsl.exe once the last waiting terminal closes, and lets a new one start over', async () => {
  startMs = 30_000
  answers = [{ code: LEGACY_HOME_ABSENT_EXIT }, { code: 0 }]
  let close = (_reason: Error): void => {}
  const closed = launch('closed', (cancel) => {
    close = cancel
    return () => {}
  })
  await vi.advanceTimersByTimeAsync(6_000)
  expect(running).toBe(1)
  close(new Error('closed'))
  expect(running).toBe(0)
  answers = [{ code: LEGACY_HOME_ABSENT_EXIT }, { code: 0 }]
  const next = launch('closed', () => () => {})
  await expect(closed).resolves.toBe('closed')
  await vi.advanceTimersByTimeAsync(60_000)
  await expect(next).resolves.toBe('launched')
})

it('stops before the next step when the terminal closes between or during steps', async () => {
  startMs = 8_000
  answers = [{ code: LEGACY_HOME_ABSENT_EXIT }, { code: 0 }]
  let close = (_reason: Error): void => {}
  const closed = launch('closed-later', (cancel) => {
    close = cancel
    return () => {}
  })
  await vi.advanceTimersByTimeAsync(9_000)
  expect(running).toBe(1)
  close(new Error('closed'))
  expect(running).toBe(0)
  await expect(closed).resolves.toBe('closed')
})

it('launches past a login to move only after a second, quick inspect', async () => {
  startMs = 30_000
  answers = [{ code: 0 }, { code: -1 }]
  const terminal = launch('login', () => () => {})

  await vi.advanceTimersByTimeAsync(29_999)
  startMs = 100
  await vi.advanceTimersByTimeAsync(5_000)
  await expect(terminal).resolves.toBe('Legacy WSL auth drain inspect failed (exit -1)')
})
