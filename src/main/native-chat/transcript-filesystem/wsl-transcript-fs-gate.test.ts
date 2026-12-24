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

it('reads every distro when their scans outnumber the old queue and take over a minute', async () => {
  const reads = ['Ubuntu', 'Debian', 'Fedora'].flatMap((distro) =>
    Array.from({ length: 40 }, (_, index) =>
      read(distro, `agent-${index}`, 'scan', answerAfter(1_000))
    )
  )
  const settled = outcomes(reads)
  await vi.advanceTimersByTimeAsync(125_000)
  expect(new Set(await settled)).toEqual(new Set(['ok']))
})

it('answers a live chat read while other distros fill the queue with scans', async () => {
  for (let index = 0; index < 200; index += 1) {
    void read(index % 2 ? 'Ubuntu' : 'Debian', `agent-${index}`, 'scan', answerAfter(1_000))
  }
  await vi.advanceTimersByTimeAsync(100)
  const chat = outcomes([read('Fedora', 'chat', 'exact', answerAfter(10))])
  let answered: string[] = []
  void chat.then((values) => (answered = values))
  await vi.advanceTimersByTimeAsync(100)
  expect(answered).toEqual(['ok'])
})

it('keeps reading other distros while one distro is stuck', async () => {
  const stuck = outcomes([read('Stuck', 'a', 'scan', never), read('Stuck', 'b', 'scan', never)])
  const healthy = outcomes([
    read('Ubuntu', 'a', 'scan', answerAfter(10)),
    read('Debian', 'a', 'scan', answerAfter(10))
  ])
  let answered: string[] = []
  void healthy.then((values) => (answered = values))
  await vi.advanceTimersByTimeAsync(10_000)
  expect(answered).toEqual(['ok', 'ok'])
  await vi.advanceTimersByTimeAsync(60_000)
  expect(await stuck).toEqual(['timeout', 'unavailable'])
})

it("refuses one distro's scans past its bound without refusing another distro", async () => {
  const flood = outcomes(
    Array.from({ length: 300 }, (_, index) => read('Ubuntu', `f-${index}`, 'scan', answerAfter(1)))
  )
  const other = outcomes([read('Debian', 'a', 'scan', answerAfter(1))])
  await vi.advanceTimersByTimeAsync(2_000)
  expect((await flood).filter((result) => result === 'capacity')).toHaveLength(44)
  expect(await other).toEqual(['ok'])
})

it('gives up on a hung distro once, not once per agent folder', async () => {
  const folders = outcomes(
    Array.from({ length: 20 }, (_, index) => read('Hung', `agent-${index}`, 'scan', never))
  )
  let settled: string[] = []
  void folders.then((values) => (settled = values))
  await vi.advanceTimersByTimeAsync(11_000)
  expect(settled).toEqual(['timeout', ...Array.from({ length: 19 }, () => 'unavailable')])
})

it('takes a read Windows cancelled as a hung distro, not as an answer', async () => {
  const cancelled = (): Promise<string> =>
    // ast-grep-ignore: test-no-real-time-wait -- runs on fake timers; Windows cancels a hung read about then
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

it('gives up on a distro that answers every scan slowly, and not on its chats', async () => {
  const folders = outcomes(
    Array.from({ length: 100 }, (_, index) =>
      read('Slow', `f-${index}`, 'scan', answerAfter(9_000))
    )
  )
  let settled: string[] = []
  void folders.then((values) => (settled = values))
  await vi.advanceTimersByTimeAsync(36_100)
  expect(settled.filter((result) => result === 'ok')).toHaveLength(4)
  expect(settled.filter((result) => result === 'unavailable')).toHaveLength(96)
  const chat = outcomes([read('Slow', 'chat', 'exact', answerAfter(9_000))])
  await vi.advanceTimersByTimeAsync(9_100)
  expect(await chat).toEqual(['ok'])
})

it('gives up a stuck chat read turn after 5 seconds, so other distros are read', async () => {
  const stuck = outcomes([read('StuckA', 'a', 'exact', never), read('StuckB', 'a', 'exact', never)])
  await vi.advanceTimersByTimeAsync(100)
  let answered: string[] = []
  void outcomes([read('Ubuntu', 'chat', 'exact', answerAfter(10))]).then(
    (values) => (answered = values)
  )
  await vi.advanceTimersByTimeAsync(4_800)
  expect(answered).toEqual([])
  await vi.advanceTimersByTimeAsync(200)
  expect(answered).toEqual(['ok'])
  await vi.advanceTimersByTimeAsync(30_000)
  expect(await stuck).toEqual(['timeout', 'timeout'])
})
