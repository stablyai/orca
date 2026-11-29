import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { ProcessResult, ProcessSpec } from '@orca/process-host/process-spec'
import { WORKER_CHILD_ABANDONED_CODE } from '../worker-thread-child-process/worker-thread-child-process'

type Step = {
  result?: Partial<ProcessResult>
  reject?: 'before-spawn' | 'after-spawn' | 'worker-lost-after-exit'
  holdResult?: boolean
  waitForExit?: boolean
}

const helperSteps: Step[] = []
const topSteps: Step[] = []
let probe: () => Promise<void>
let quit: () => void
let confirmExit: () => void
let completeRun: (() => void) | undefined
let exitListeners = process.listeners('exit')

vi.mock('node:fs/promises', () => ({
  access: () => probe(),
  constants: { X_OK: 1 }
}))
vi.mock('../../shared/app-lifecycle/app-environment', () => ({
  hasAppEnvironment: () => true,
  getAppEnvironment: () => ({
    onWillQuit: (handler: () => void) => {
      quit = handler
    }
  })
}))
vi.mock('@orca/process-host', () => ({ runProcess: runScript }))

const topOutput = (memory = '222B'): string =>
  [
    'Processes: 3 total, 1 running',
    '2026/11/28 20:29:19',
    'SharedLibs: 637M resident',
    'PhysMem: 24G used',
    '',
    'PID    MEM  ',
    ...[0, 42_000, 42_001].filter((pid) => pid !== process.pid).map((pid) => `  ${pid}  166M+`),
    `${process.pid}  ${memory}  `,
    '',
    ''
  ].join('\n')

function helper(bytes: number): Step {
  return { result: { stdout: `${process.pid} ${bytes}\n` } }
}

function timeout(waitForExit = false): Step {
  return {
    result: { timedOut: true, code: null, signal: 'SIGTERM' },
    holdResult: true,
    waitForExit
  }
}

async function finishRunAfter(ms: number): Promise<void> {
  await vi.advanceTimersByTimeAsync(ms)
  completeRun?.()
}

async function runScript(spec: ProcessSpec): Promise<ProcessResult> {
  const top = spec.program === '/usr/bin/top'
  const step = (top ? topSteps : helperSteps).shift() ?? { result: { code: 1 } }
  const exit = (): void => spec.onChildTerminated?.()
  if (step.waitForExit || step.reject === 'after-spawn') {
    confirmExit = exit
  }
  if (step.reject === 'after-spawn') {
    throw new Error('child transport failed')
  }
  if (step.holdResult) {
    const pending = Promise.withResolvers<void>()
    completeRun = pending.resolve
    const onAbort = (): void => pending.resolve()
    spec.signal?.addEventListener('abort', onAbort, { once: true })
    await pending.promise
    spec.signal?.removeEventListener('abort', onAbort)
    completeRun = undefined
  }
  if (!step.waitForExit) {
    exit()
  }
  if (step.reject === 'before-spawn') {
    throw new Error('ENOENT')
  }
  if (step.reject === 'worker-lost-after-exit') {
    throw Object.assign(new Error('worker transport ended after exit'), {
      code: WORKER_CHILD_ABANDONED_CODE
    })
  }
  return {
    code: 0,
    signal: null,
    stdout: top ? topOutput() : '',
    stderr: '',
    timedOut: false,
    ...step.result,
    ...(spec.signal?.aborted ? { signal: 'SIGTERM', code: null, timedOut: false } : {})
  }
}

beforeEach(() => {
  vi.resetModules()
  vi.useFakeTimers()
  exitListeners = process.listeners('exit')
  helperSteps.length = 0
  topSteps.length = 0
  completeRun = undefined
  probe = () => Promise.resolve()
  quit = () => {
    throw new Error('quit handler missing')
  }
  confirmExit = () => {
    throw new Error('child exit missing')
  }
})

afterEach(() => {
  for (const listener of process.listeners('exit')) {
    if (!exitListeners.includes(listener)) {
      process.removeListener('exit', listener)
    }
  }
  vi.useRealTimers()
})

async function sampler() {
  const { readDarwinProcessFootprints } = await import('./darwin-process-footprint')
  return async () => {
    const sample = await readDarwinProcessFootprints()
    return sample ? [sample.source, sample.footprints.get(process.pid)] : null
  }
}

it('backs off after a transient timeout without opening the top fallback', async () => {
  const read = await sampler()
  helperSteps.push(timeout(), helper(111))
  topSteps.push({})
  const pending = read()
  await finishRunAfter(5_000)
  expect(await pending).toBeNull()
  expect(await read()).toBeNull()
  await vi.advanceTimersByTimeAsync(700_000)
  expect(await read()).toEqual(['helper', 111])
})

it('uses top when the helper is not executable', async () => {
  probe = () => Promise.reject(new Error('not executable'))
  const read = await sampler()
  topSteps.push({})
  expect(await read()).toEqual(['top', 222])
})

it('treats a worker loss after confirmed exit as transient', async () => {
  const read = await sampler()
  helperSteps.push({ reject: 'worker-lost-after-exit' }, helper(111))
  topSteps.push({})
  expect(await read()).toBeNull()
  await vi.advanceTimersByTimeAsync(15_000)
  expect(await read()).toEqual(['helper', 111])
})

it('keeps a post-spawn rejection transient after exit is confirmed and cools down after three bad exits', async () => {
  const read = await sampler()
  helperSteps.push({ reject: 'after-spawn' }, { result: { code: 1 } }, { result: { code: 1 } })
  topSteps.push({})
  const pending = read()
  await vi.advanceTimersByTimeAsync(0)
  confirmExit()
  expect(await pending).toBeNull()
  await vi.advanceTimersByTimeAsync(20_000)
  expect(await read()).toBeNull()
  await vi.advanceTimersByTimeAsync(20_000)
  expect(await read()).toEqual(['top', 222])
})

it('expires samples on monotonic age, a wall rollback, or a sleep-sized wall advance', async () => {
  const read = await sampler()
  helperSteps.push(helper(111), timeout(), timeout())
  expect(await read()).toEqual(['helper', 111])
  await vi.advanceTimersByTimeAsync(2_000)
  const first = read()
  await finishRunAfter(5_000)
  expect(await first).toEqual(['helper', 111])

  const wall = Date.now()
  vi.setSystemTime(wall - 20_000)
  expect(await read()).toBeNull()
  vi.setSystemTime(wall + 3_600_000)
  expect(await read()).toBeNull()
  vi.setSystemTime(wall)
  await vi.advanceTimersByTimeAsync(8_000)
  const expired = read()
  await finishRunAfter(5_000)
  expect(await expired).toBeNull()
})

it('validates the sampled rows, including absent measurements and truncated output', async () => {
  const { parseHelperFootprints, parseTopFootprints } = await import('./darwin-process-footprint')
  const missingPid = process.pid === 42_000 ? 42_001 : 42_000
  const valid = topOutput('1.5G').replace(
    new RegExp(`  ${missingPid}  166M\\+`),
    `  ${missingPid}  N/A`
  )
  const parsed = parseTopFootprints(valid)
  expect(parsed.ok && parsed.footprints.get(process.pid)).toBe(1_610_612_736)
  expect(parsed.ok && parsed.footprints.get(missingPid)).toBeUndefined()
  expect(parseTopFootprints(`${valid.trimEnd()}\ngarbage\n`)).toEqual({
    ok: false,
    reason: 'malformed-row'
  })
  expect(parseTopFootprints(`${valid.trimEnd()}\n${process.pid}  12K-\n`)).toEqual({
    ok: false,
    reason: 'duplicate-pid'
  })
  expect(parseTopFootprints(valid.replace('PID    MEM', 'PID    RSS'))).toEqual({
    ok: false,
    reason: 'no-header'
  })
  expect(parseHelperFootprints(`${missingPid} 0\n`)).toEqual({ ok: false, reason: 'self-missing' })
  const read = await sampler()
  helperSteps.push({ result: { stdout: `${process.pid} 111\n`, outputTruncated: true } })
  expect(await read()).toBeNull()
})

it('shares the same fallback across callers while the helper is in flight', async () => {
  const read = await sampler()
  helperSteps.push({ result: { code: null, signal: 'SIGKILL' } })
  topSteps.push({}, { result: { stdout: topOutput('333B') } })
  const first = read()
  const second = read()
  expect(await Promise.all([first, second])).toEqual([
    ['top', 222],
    ['top', 222]
  ])
})

it('returns no sample after quit interrupts the executable probe', async () => {
  const access = Promise.withResolvers<void>()
  probe = () => access.promise
  const read = await sampler()
  helperSteps.push(helper(111))
  topSteps.push({})
  const pending = read()
  quit()
  access.resolve()
  expect(await pending).toBeNull()
  expect(await read()).toBeNull()
})

it('returns no sample after quit interrupts the runner', async () => {
  const read = await sampler()
  helperSteps.push({ ...helper(111), holdResult: true }, helper(333))
  topSteps.push({})
  const pending = read()
  await vi.advanceTimersByTimeAsync(1_000)
  quit()
  expect(await pending).toBeNull()
  expect(await read()).toBeNull()
})

it('keeps a retry blocked after repeated timeouts and resets recovery after a success', async () => {
  const read = await sampler()
  helperSteps.push(
    ...Array.from({ length: 7 }, () => timeout()),
    helper(111),
    timeout(),
    helper(333)
  )
  for (let i = 0; i < 4; i++) {
    const pending = read()
    await finishRunAfter(5_000)
    expect(await pending).toBeNull()
    await vi.advanceTimersByTimeAsync(10_000)
  }
  const blocked = read()
  await finishRunAfter(6_000)
  expect(await blocked).toBeNull()
  await vi.advanceTimersByTimeAsync(12_000)
  for (let i = 0; i < 3; i++) {
    const pending = read()
    await finishRunAfter(5_000)
    expect(await pending).toBeNull()
    await vi.advanceTimersByTimeAsync(70_000)
  }
  expect(await read()).toEqual(['helper', 111])
  await vi.advanceTimersByTimeAsync(3_000)
  const afterSuccess = read()
  await finishRunAfter(5_000)
  expect(await afterSuccess).toEqual(['helper', 111])
  await vi.advanceTimersByTimeAsync(8_000)
  expect(await read()).toEqual(['helper', 333])
})

it('recovers despite a warm top sample and can retain fresh helper bytes during cooldown', async () => {
  const read = await sampler()
  helperSteps.push({ reject: 'before-spawn' }, helper(111), { result: { code: 1 } })
  topSteps.push({}, {})
  expect(await read()).toEqual(['top', 222])
  await vi.advanceTimersByTimeAsync(598_000)
  expect(await read()).toEqual(['top', 222])
  await vi.advanceTimersByTimeAsync(4_000)
  expect(await read()).toEqual(['helper', 111])
  await vi.advanceTimersByTimeAsync(3_000)
  expect(await read()).toEqual(['helper', 111])
  await vi.advanceTimersByTimeAsync(1_000)
  expect(await read()).toEqual(['helper', 111])
  await vi.advanceTimersByTimeAsync(20_000)
  helperSteps.push(helper(333), { result: { code: null, signal: 'SIGKILL' } })
  topSteps.push({ result: { code: 1 } })
  expect(await read()).toEqual(['helper', 333])
  await vi.advanceTimersByTimeAsync(3_000)
  expect(await read()).toEqual(['helper', 333])
  expect(await read()).toEqual(['helper', 333])
  vi.setSystemTime(Date.now() + 15_000)
  expect(await read()).toBeNull()
})

it('treats a timed-out child with unconfirmed exit as fatal and blocks another spawn', async () => {
  const read = await sampler()
  helperSteps.push(timeout(true), helper(111))
  topSteps.push({})
  const pending = read()
  await finishRunAfter(5_000)
  await vi.advanceTimersByTimeAsync(3_000)
  expect(await pending).toBeNull()
  await vi.advanceTimersByTimeAsync(40_000)
  expect(await read()).toBeNull()
  confirmExit()
  expect(await read()).toEqual(['top', 222])
})

it('keeps bad exits separated by timeouts transient', async () => {
  const read = await sampler()
  const badExit: Step = { result: { code: 1 } }
  helperSteps.push(badExit, timeout(), badExit, timeout(), badExit, helper(111))
  topSteps.push({})
  for (let failure = 0; failure < 5; failure++) {
    const pending = read()
    await finishRunAfter(5_000)
    expect(await pending).toBeNull()
    await vi.advanceTimersByTimeAsync(70_000)
  }
  expect(await read()).toEqual(['helper', 111])
})

it('releases callers on quit while child exit remains unconfirmed', async () => {
  const read = await sampler()
  helperSteps.push(timeout(true))
  topSteps.push({})
  const pending = read()
  let result: Awaited<ReturnType<typeof read>> | undefined
  void pending.then((sample) => {
    result = sample
  })
  await finishRunAfter(5_000)
  await vi.advanceTimersByTimeAsync(0)
  quit()
  await vi.advanceTimersByTimeAsync(0)
  expect(result).toBeNull()
  expect(await read()).toBeNull()
  confirmExit()
})
