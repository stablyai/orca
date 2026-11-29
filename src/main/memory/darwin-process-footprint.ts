import { access, constants } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { runProcess } from '@orca/process-host'
import type { ProcessResult } from '@orca/process-host/process-spec'
import { getAppEnvironment, hasAppEnvironment } from '../../shared/app-lifecycle/app-environment'
import { launchOwnedProcessSpecOnPosixWorker } from '../git/command-runner/process-capture/process-spec-worker-launch'
import { isAbandonedWorkerChildError } from '../worker-thread-child-process/worker-thread-child-process'
import { parseHelperFootprints, parseTopFootprints } from './darwin-footprint-output'

export { parseHelperFootprints, parseTopFootprints } from './darwin-footprint-output'

const HELPER_PATH = join(dirname(process.execPath), 'orca-process-footprint')
const MAX_SAMPLE_AGE_MS = 10_000
const SHARE_WINDOW_MS = 1_500
const COOLDOWN_MS = 600_000
const FENCE_WAIT_MS = 2_000
const SAMPLE_TIMEOUT_MS = 5_000
const SAMPLE_MAX_BUFFER = 4 * 1024 * 1024

type FootprintSource = 'helper' | 'top'
export type FootprintSample = {
  source: FootprintSource
  footprints: ReadonlyMap<number, number>
  capturedAtMono: number
  capturedAtWall: number
}

type Outcome = 'ok' | 'aborted' | 'unavailable' | 'fatal' | 'timeout' | 'bad-exit'
type SourceHealth = {
  sample: FootprintSample | null
  transientFailures: number
  consecutiveBadExits: number
  retryAt: number
  cooldownUntil: number
  gapUntil: number
}

function initialHealth(): SourceHealth {
  return {
    sample: null,
    transientFailures: 0,
    consecutiveBadExits: 0,
    retryAt: 0,
    cooldownUntil: 0,
    gapUntil: 0
  }
}

const health = { helper: initialHealth(), top: initialHealth() }
const controller = new AbortController()
let quitHookInstalled = false
let helperChecked = false
let childFence = false
let resolveFence: (() => void) | undefined
let flight: Promise<FootprintSource> | null = null

function ensureQuitFence(): void {
  if (quitHookInstalled) {
    return
  }
  quitHookInstalled = true
  const quit = (): void => controller.abort()
  if (hasAppEnvironment()) {
    getAppEnvironment().onWillQuit(quit)
  }
  // Headless exit can only attempt the first signal synchronously.
  process.once('exit', quit)
}

function waitForChildExit(): Promise<void> {
  const { signal } = controller
  if (!childFence || signal.aborted) {
    return Promise.resolve()
  }
  return new Promise<void>((resolve) => {
    const finish = (): void => {
      clearTimeout(timer)
      signal.removeEventListener('abort', finish)
      resolveFence = undefined
      resolve()
    }
    const timer = setTimeout(finish, FENCE_WAIT_MS)
    timer.unref()
    resolveFence = finish
    signal.addEventListener('abort', finish, { once: true })
  })
}

export function isFootprintSampleFresh(sample: FootprintSample): boolean {
  const monoAge = performance.now() - sample.capturedAtMono
  const wallAge = Date.now() - sample.capturedAtWall
  return monoAge >= 0 && wallAge >= 0 && Math.max(monoAge, wallAge) <= MAX_SAMPLE_AGE_MS
}

function cached(source: FootprintSource): FootprintSample | null {
  const sample = health[source].sample
  return sample && isFootprintSampleFresh(sample) ? sample : null
}

function admitted(source: FootprintSource): boolean {
  const { retryAt, cooldownUntil, gapUntil } = health[source]
  return (
    !controller.signal.aborted &&
    !childFence &&
    performance.now() >= Math.max(retryAt, cooldownUntil, gapUntil)
  )
}

function updateHealth(source: FootprintSource, outcome: Outcome, started: number): Outcome {
  if (outcome === 'aborted') {
    return outcome
  }
  const state = health[source]
  const completed = performance.now()
  state.gapUntil = completed + Math.max(SHARE_WINDOW_MS, completed - started)
  if (outcome === 'bad-exit' && ++state.consecutiveBadExits >= 3) {
    outcome = 'fatal'
  }
  if (outcome !== 'bad-exit') {
    state.consecutiveBadExits = 0
  }
  if (outcome === 'timeout' || outcome === 'bad-exit') {
    state.retryAt = completed + Math.min(2_000 * 2 ** state.transientFailures++, 60_000)
  } else {
    state.transientFailures = 0
    state.retryAt = 0
    state.cooldownUntil = outcome === 'ok' ? 0 : completed + COOLDOWN_MS
    if (source === 'helper' && outcome !== 'ok') {
      helperChecked = false
    }
  }
  return outcome
}

function classifyResult(
  result: ProcessResult | undefined,
  fenceClearedAtReject: boolean,
  workerLost: boolean
): Outcome {
  if (controller.signal.aborted) {
    return 'aborted'
  }
  if (childFence) {
    return 'fatal'
  }
  if (!result && fenceClearedAtReject && !workerLost) {
    return 'unavailable'
  }
  if (result?.timedOut) {
    return 'timeout'
  }
  if (result && result.signal !== null) {
    return 'fatal'
  }
  return result?.code === 0 && !result.outputTruncated ? 'ok' : 'bad-exit'
}

async function sampleSource(source: FootprintSource): Promise<Outcome> {
  if (source === 'helper' && !helperChecked) {
    try {
      await access(HELPER_PATH, constants.X_OK)
      helperChecked = true
    } catch {
      return controller.signal.aborted
        ? 'aborted'
        : updateHealth(source, 'unavailable', performance.now())
    }
  }
  if (controller.signal.aborted) {
    return 'aborted'
  }

  const capturedAtMono = performance.now()
  const capturedAtWall = Date.now()
  let result: ProcessResult | undefined
  let fenceClearedAtReject = false
  let workerLost = false
  childFence = true
  try {
    result = await runProcess({
      program: source === 'helper' ? HELPER_PATH : '/usr/bin/top',
      args: source === 'helper' ? [] : ['-l', '1', '-stats', 'pid,mem'],
      env: { ...process.env, LC_ALL: 'C', LANG: 'C' },
      maxOutputBytes: SAMPLE_MAX_BUFFER,
      timeoutMs: SAMPLE_TIMEOUT_MS,
      signal: controller.signal,
      ...(process.type === 'browser'
        ? { terminationBarrier: true, launch: launchOwnedProcessSpecOnPosixWorker }
        : {}),
      onChildTerminated: () => {
        childFence = false
        resolveFence?.()
      }
    })
  } catch (error) {
    fenceClearedAtReject = !childFence
    workerLost = isAbandonedWorkerChildError(error)
  }
  await waitForChildExit()
  const outcome = classifyResult(result, fenceClearedAtReject, workerLost)
  if (outcome === 'ok' && result) {
    const parsed =
      source === 'helper' ? parseHelperFootprints(result.stdout) : parseTopFootprints(result.stdout)
    if (parsed.ok) {
      updateHealth(source, 'ok', capturedAtMono)
      health[source].sample = {
        source,
        footprints: parsed.footprints,
        capturedAtMono,
        capturedAtWall
      }
      return 'ok'
    }
    return updateHealth(source, 'bad-exit', capturedAtMono)
  }
  return updateHealth(source, outcome, capturedAtMono)
}

async function sampleFlight(source: FootprintSource): Promise<FootprintSource> {
  if (source === 'helper') {
    const outcome = await sampleSource('helper')
    if (outcome !== 'unavailable' && outcome !== 'fatal') {
      return 'helper'
    }
  }
  if (!cached('top') && admitted('top')) {
    await sampleSource('top')
  }
  return 'top'
}

/** A read may use top during helper cooldown. */
export async function readDarwinProcessFootprints(): Promise<FootprintSample | null> {
  ensureQuitFence()
  if (controller.signal.aborted) {
    return null
  }
  const helper = cached('helper')
  if (helper && performance.now() - helper.capturedAtMono <= SHARE_WINDOW_MS) {
    return helper
  }

  if (!flight) {
    const source = performance.now() < health.helper.cooldownUntil ? 'top' : 'helper'
    const top = source === 'top' ? cached('top') : null
    if (top || !admitted(source)) {
      return top ?? helper
    }
    flight = sampleFlight(source).finally(() => {
      flight = null
    })
  }
  const source = await flight
  return controller.signal.aborted ? null : (cached(source) ?? cached('helper'))
}
