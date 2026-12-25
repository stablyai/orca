import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { runWslTranscriptFsTask, type WslTranscriptFsTaskPriority } from './wsl-transcript-fs-gate'

beforeEach(() => {
  vi.useFakeTimers()
  vi.spyOn(console, 'warn').mockImplementation(() => undefined)
})

afterEach(async () => {
  // The queue is module state; leave it empty for the next test.
  await vi.runAllTimersAsync()
  vi.useRealTimers()
  vi.restoreAllMocks()
})

function read(
  distro: string,
  file: string,
  priority: WslTranscriptFsTaskPriority,
  task: () => Promise<string>
): Promise<string> {
  return runWslTranscriptFsTask(
    { operation: 'stat', path: `\\\\wsl.localhost\\${distro}\\${file}`, priority },
    task
  )
}

function answerAfter(ms: number): () => Promise<string> {
  // ast-grep-ignore: test-no-real-time-wait -- runs on fake timers; this is how long the distro takes to answer
  return () => new Promise((resolve) => setTimeout(() => resolve('ok'), ms))
}

const never = (): Promise<string> => new Promise(() => undefined)

function outcomes(reads: Promise<string>[]): Promise<string[]> {
  return Promise.all(reads.map((pending) => pending.catch((error) => String(error.code))))
}

it('takes a read Windows cancelled as a hung distro, not as an answer', async () => {
  const cancelled = (): Promise<string> =>
    new Promise((_, reject) =>
      setTimeout(
        () =>
          reject(Object.assign(new Error('ECANCELED: operation canceled'), { code: 'ECANCELED' })),
        17_000
      )
    )
  const reads = outcomes(['a', 'b', 'c'].map((file) => read('Cancelled', file, 'exact', cancelled)))
  let settled: string[] = []
  void reads.then((values) => (settled = values))
  await vi.advanceTimersByTimeAsync(18_000)
  expect(settled).toEqual(['timeout', 'unavailable', 'unavailable'])
})

it("keeps a chat's reads in a distro whose history scan stalled", async () => {
  const scans = outcomes([read('Loaded', 'a', 'scan', never), read('Loaded', 'b', 'scan', never)])
  await vi.advanceTimersByTimeAsync(9_990)
  const waiting = outcomes(
    ['c', 'd'].map((file) => read('Loaded', file, 'exact', answerAfter(100)))
  )
  await vi.advanceTimersByTimeAsync(20)
  const after = outcomes([
    read('Loaded', 'e', 'exact', answerAfter(100)),
    read('Loaded', 'f', 'scan', answerAfter(100))
  ])
  await vi.advanceTimersByTimeAsync(1_000)
  expect(await scans).toEqual(['timeout', 'unavailable'])
  expect(await waiting).toEqual(['ok', 'ok'])
  expect(await after).toEqual(['ok', 'unavailable'])
})
