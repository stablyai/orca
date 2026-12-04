import { lstat, readdir, stat } from 'node:fs/promises'
import { resolve } from 'node:path'
import { waitForPromiseWithSignal } from '../../shared/concurrency/abort-signal-reason'
import { isDefinitiveAbsence } from '../../shared/errors/definitive-filesystem-absence'
import { credentialStagePaths, isHeldStageEntry } from './native-file-credential-stage'

const CROSS_PROCESS_SETTLE_ATTEMPTS = 10
const CROSS_PROCESS_SETTLE_MS = 15
const activeSwitchWaiters = new Map<string, Promise<void>>()

type SharedCrossProcessPoll = {
  promise: Promise<'settled' | 'pending'>
  cancel: AbortController
  waiters: number
}
const crossProcessSettleInFlight = new Map<string, SharedCrossProcessPoll>()

function pauseAbortable(ms: number, signal: AbortSignal): Promise<boolean> {
  if (signal.aborted) {
    return Promise.resolve(false)
  }
  return new Promise<boolean>((resolveFn) => {
    const onAbort = (): void => {
      clearTimeout(timer)
      resolveFn(false)
    }
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort)
      resolveFn(!signal.aborted)
    }, ms)
    timer.unref?.()
    signal.addEventListener('abort', onAbort, { once: true })
  })
}

/** True when a cross-process switch lock or pre-link hold exists, or marker I/O failed. */
export async function hasCrossProcessAntigravityCredentialSwitch(
  path: string,
  signal?: AbortSignal
): Promise<boolean> {
  if (process.platform === 'win32') {
    return false
  }
  if (signal?.aborted) {
    return true
  }
  const paths = credentialStagePaths(path)
  try {
    await lstat(paths.lockPath)
    return true
  } catch (error) {
    if (!isDefinitiveAbsence(error)) {
      return true
    }
  }
  if (signal?.aborted) {
    return true
  }
  try {
    const entries = await readdir(paths.stageDir)
    return entries.some((entry) => isHeldStageEntry(paths.base, entry))
  } catch (error) {
    return !isDefinitiveAbsence(error)
  }
}

async function pollCrossProcessSettlement(
  path: string,
  signal: AbortSignal
): Promise<'settled' | 'pending'> {
  if (signal.aborted) {
    return 'pending'
  }
  if (!(await hasCrossProcessAntigravityCredentialSwitch(path, signal))) {
    return 'settled'
  }
  for (let attempt = 0; attempt < CROSS_PROCESS_SETTLE_ATTEMPTS; attempt++) {
    if (signal.aborted) {
      return 'pending'
    }
    if (
      await stat(path).then(
        () => true,
        () => false
      )
    ) {
      return 'settled'
    }
    if (!(await pauseAbortable(CROSS_PROCESS_SETTLE_MS, signal))) {
      return 'pending'
    }
    if (signal.aborted) {
      return 'pending'
    }
    if (!(await hasCrossProcessAntigravityCredentialSwitch(path, signal))) {
      return 'settled'
    }
  }
  if (signal.aborted) {
    return 'pending'
  }
  return (await hasCrossProcessAntigravityCredentialSwitch(path, signal)) ? 'pending' : 'settled'
}

/**
 * Waits for an active in-process or cross-process POSIX switch on `path` (coalesced per path).
 * Returns `'aborted'` if `signal` cancelled, `'pending'` if still held after the bounded wait,
 * or `'settled'` when no active switch remains (caller should re-check `path`).
 */
export async function waitForAntigravityCredentialSwitchSettlement(
  path: string,
  signal?: AbortSignal
): Promise<'settled' | 'pending' | 'aborted'> {
  if (process.platform === 'win32') {
    return 'settled'
  }
  if (signal?.aborted) {
    return 'aborted'
  }
  const key = resolve(path)
  const active = activeSwitchWaiters.get(key)
  if (active) {
    try {
      await waitForPromiseWithSignal(active, signal)
    } catch {
      return 'aborted'
    }
    if (signal?.aborted) {
      return 'aborted'
    }
  }
  let shared = crossProcessSettleInFlight.get(key)
  if (!shared) {
    const cancel = new AbortController()
    const entry: SharedCrossProcessPoll = {
      cancel,
      waiters: 0,
      promise: pollCrossProcessSettlement(path, cancel.signal).finally(() => {
        if (crossProcessSettleInFlight.get(key) === entry) {
          crossProcessSettleInFlight.delete(key)
        }
      })
    }
    crossProcessSettleInFlight.set(key, entry)
    shared = entry
  }
  shared.waiters += 1
  try {
    const result = await waitForPromiseWithSignal(shared.promise, signal)
    return signal?.aborted ? 'aborted' : result
  } catch {
    return 'aborted'
  } finally {
    shared.waiters -= 1
    if (shared.waiters <= 0) {
      shared.cancel.abort()
      if (crossProcessSettleInFlight.get(key) === shared) {
        crossProcessSettleInFlight.delete(key)
      }
    }
  }
}

export function enterActiveCredentialSwitch(path: string): () => void {
  const key = resolve(path)
  let releaseWaiter!: () => void
  const done = new Promise<void>((resolveFn) => {
    releaseWaiter = resolveFn
  })
  const previous = activeSwitchWaiters.get(key)
  const current = previous ? previous.then(() => done) : done
  activeSwitchWaiters.set(key, current)
  return () => {
    releaseWaiter()
    if (activeSwitchWaiters.get(key) === current) {
      activeSwitchWaiters.delete(key)
    }
  }
}
