import { afterEach, expect, it, vi } from 'vitest'
import {
  createCoalescedAntigravityReader,
  createSerializedAntigravityReader,
  isAntigravityTranscriptPathStalled,
  settleRetiredAntigravityTranscriptReads
} from './antigravity-transcript-async-reads'

afterEach(() => {
  vi.useRealTimers()
  settleRetiredAntigravityTranscriptReads()
})

it('gives a later hook its own read instead of one begun before it arrived', async () => {
  const read = createSerializedAntigravityReader<string | undefined>()
  let content = 'first prompt'
  let finishFirst!: () => void
  const firstOpen = new Promise<void>((resolve) => {
    finishFirst = resolve
  })
  let firstWanted = true
  const started: string[] = []

  const first = read(
    'prompt:/t.jsonl',
    'pane',
    () => firstWanted,
    async () => {
      const seen = content
      started.push('first')
      await firstOpen
      return seen
    },
    undefined
  )
  const second = read(
    'prompt:/t.jsonl',
    'pane',
    () => true,
    async (keepReading) => {
      started.push('second')
      return keepReading() ? content : undefined
    },
    undefined
  )
  // The first hook timed out and the transcript grew while its read was still open.
  firstWanted = false
  content = 'second prompt'
  await Promise.resolve()
  expect(started).toEqual(['first'])
  finishFirst()

  expect(await first).toBe('first prompt')
  expect(await second).toBe('second prompt')
})

it('cancels queued waiters on abort and fails fast across panes once both slots are abandoned', async () => {
  vi.useFakeTimers()
  const readOrigin = createCoalescedAntigravityReader<string | undefined>()
  const readText = createSerializedAntigravityReader<string | undefined>()
  const releases: (() => void)[] = []
  const hang = () =>
    new Promise<string | undefined>((resolve) => {
      releases.push(() => resolve('late'))
    })

  const c1 = new AbortController()
  const c2 = new AbortController()
  const hung1 = readOrigin('/hung-1.jsonl', 'pane-1', () => !c1.signal.aborted, hang, undefined, {
    path: '/hung-1.jsonl',
    signal: c1.signal
  })
  const hung2 = readOrigin('/hung-2.jsonl', 'pane-2', () => !c2.signal.aborted, hang, undefined, {
    path: '/hung-2.jsonl',
    signal: c2.signal
  })

  // A still-wanted waiter stays queued under healthy slow contention, then settles immediately when aborted.
  const cWait = new AbortController()
  let paneWaitSettled = false
  const paneWait = readOrigin(
    '/healthy-wait.jsonl',
    'pane-wait',
    () => !cWait.signal.aborted,
    async () => 'healthy',
    undefined,
    { path: '/healthy-wait.jsonl', signal: cWait.signal }
  ).then((value) => {
    paneWaitSettled = true
    return value
  })
  await vi.advanceTimersByTimeAsync(1_000)
  expect(paneWaitSettled).toBe(false)
  cWait.abort()
  await vi.advanceTimersByTimeAsync(0)
  expect(paneWaitSettled).toBe(true)
  expect(await paneWait).toBeUndefined()

  // Once both hung opens abort at timeout, queued waiters settle at once and uncached panes fail fast in 0ms.
  let queuedBehindHungSettled = false
  const queuedBehindHung = readOrigin(
    '/healthy-queued.jsonl',
    'pane-q',
    () => true,
    async () => 'healthy',
    undefined
  ).then((value) => {
    queuedBehindHungSettled = true
    return value
  })
  c1.abort()
  c2.abort()
  await vi.advanceTimersByTimeAsync(0)
  expect(queuedBehindHungSettled).toBe(true)
  expect(await queuedBehindHung).toBeUndefined()
  expect(isAntigravityTranscriptPathStalled('/hung-1.jsonl')).toBe(true)

  // Prompt/stop serialized reads on a hung path fail fast without consuming a slot or chaining behind hung I/O.
  let promptCalls = 0
  expect(
    await readText(
      'prompt:/hung-1.jsonl',
      'pane-1',
      () => true,
      async () => {
        promptCalls += 1
        return 'prompt'
      },
      undefined,
      { path: '/hung-1.jsonl' }
    )
  ).toBeUndefined()
  expect(promptCalls).toBe(0)

  // Uncached pane fails fast in 0ms while both slots remain pinned by abandoned opens.
  let pane4Settled = false
  const pane4 = readOrigin(
    '/healthy-4.jsonl',
    'pane-4',
    () => true,
    async () => 'healthy',
    undefined
  ).then((value) => {
    pane4Settled = true
    return value
  })
  await vi.advanceTimersByTimeAsync(0)
  expect(pane4Settled).toBe(true)
  expect(await pane4).toBeUndefined()

  // Releasing the hung physical opens frees the slots for future reads.
  for (const release of releases.splice(0)) {
    release()
  }
  await Promise.all([hung1, hung2])
  expect(isAntigravityTranscriptPathStalled('/hung-1.jsonl')).toBe(false)
  expect(
    await readOrigin(
      '/healthy-5.jsonl',
      'pane-5',
      () => true,
      async () => 'recovered',
      undefined
    )
  ).toBe('recovered')
})

it('cancels queued serialized waiters on abort and drains the queue when an active read aborts', async () => {
  const read = createSerializedAntigravityReader<string | undefined>()
  let releaseFirst!: () => void
  const firstOpen = new Promise<void>((resolve) => {
    releaseFirst = resolve
  })
  const started: string[] = []

  const first = read(
    'prompt:/ser.jsonl',
    'pane-s',
    () => true,
    async () => {
      started.push('first')
      await firstOpen
      return 'one'
    },
    undefined,
    { path: '/ser.jsonl' }
  )
  const cancelQueued = new AbortController()
  const queuedAborted = read(
    'prompt:/ser.jsonl',
    'pane-s',
    () => !cancelQueued.signal.aborted,
    async () => {
      started.push('aborted')
      return 'aborted'
    },
    undefined,
    { path: '/ser.jsonl', signal: cancelQueued.signal }
  )
  const queuedLive = read(
    'prompt:/ser.jsonl',
    'pane-s',
    () => true,
    async () => {
      started.push('live')
      return 'live'
    },
    undefined,
    { path: '/ser.jsonl' }
  )

  cancelQueued.abort()
  expect(await queuedAborted).toBeUndefined()
  releaseFirst()
  expect(await first).toBe('one')
  expect(await queuedLive).toBe('live')
  expect(started).toEqual(['first', 'live'])

  // Active abort immediately drains queued entries behind the hung read.
  let releaseHung!: () => void
  const hungOpen = new Promise<void>((resolve) => {
    releaseHung = resolve
  })
  const cancelActive = new AbortController()
  const hung = read(
    'prompt:/ser-hung.jsonl',
    'pane-s',
    () => !cancelActive.signal.aborted,
    async () => {
      await hungOpen
      return 'late'
    },
    undefined,
    { path: '/ser-hung.jsonl', signal: cancelActive.signal }
  )
  const behindHung = read(
    'prompt:/ser-hung.jsonl',
    'pane-s',
    () => true,
    async () => 'never',
    undefined,
    { path: '/ser-hung.jsonl' }
  )
  cancelActive.abort()
  expect(await hung).toBeUndefined()
  expect(await behindHung).toBeUndefined()
  releaseHung()
})
