import { lstat, readdir } from 'node:fs/promises'
import { basename, resolve } from 'node:path'
import { waitForPromiseWithSignal } from '../../../shared/concurrency/abort-signal-reason'
import { isDefinitiveAbsence } from '../../../shared/errors/definitive-filesystem-absence'
import { credentialFileHasContent } from '../../credentials/integration-credential-file'
import {
  credentialStagePaths,
  hasPrePublishHeldEntry,
  isRollbackStageEntry
} from './native-file-credential-stage'

const CROSS_PROCESS_SETTLE_ATTEMPTS = 10
const CROSS_PROCESS_SETTLE_MS = 15
const activeSwitchWaiters = new Map<string, Promise<void>>()

type SharedCrossProcessPoll = {
  promise: Promise<'settled' | 'pending' | 'conflict'>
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

async function probeStageState(
  path: string,
  signal?: AbortSignal
): Promise<'clear' | 'active' | 'conflict'> {
  if (process.platform === 'win32') {
    return 'clear'
  }
  if (signal?.aborted) {
    return 'active'
  }
  const paths = credentialStagePaths(path)
  try {
    await lstat(paths.lockPath)
    return 'active'
  } catch (error) {
    if (!isDefinitiveAbsence(error)) {
      return 'active'
    }
  }
  if (signal?.aborted) {
    return 'active'
  }
  try {
    const entries = await readdir(paths.stageDir)
    const lockName = basename(paths.lockPath)
    if (entries.includes(lockName) || hasPrePublishHeldEntry(paths.base, entries)) {
      return 'active'
    }
    if (entries.some((entry) => isRollbackStageEntry(paths.base, entry))) {
      return 'conflict'
    }
    return 'clear'
  } catch (error) {
    return isDefinitiveAbsence(error) ? 'clear' : 'active'
  }
}

/** True when a cross-process switch lock, pre-link hold, or unresolved rollback exists, or marker I/O failed. */
export async function hasCrossProcessAntigravityCredentialSwitch(
  path: string,
  signal?: AbortSignal
): Promise<boolean> {
  return (await probeStageState(path, signal)) !== 'clear'
}

async function pollCrossProcessSettlement(
  path: string,
  signal: AbortSignal
): Promise<'settled' | 'pending' | 'conflict'> {
  if (signal.aborted) {
    return 'pending'
  }
  const initialState = await probeStageState(path, signal)
  if (initialState === 'clear') {
    return 'settled'
  }
  if (initialState === 'conflict') {
    return 'conflict'
  }
  for (let attempt = 0; attempt < CROSS_PROCESS_SETTLE_ATTEMPTS; attempt++) {
    if (signal.aborted) {
      return 'pending'
    }
    if (await credentialFileHasContent(path)) {
      return 'settled'
    }
    if (!(await pauseAbortable(CROSS_PROCESS_SETTLE_MS, signal))) {
      return 'pending'
    }
    if (signal.aborted) {
      return 'pending'
    }
    const state = await probeStageState(path, signal)
    if (state === 'clear') {
      return 'settled'
    }
    if (state === 'conflict') {
      return 'conflict'
    }
  }
  if (signal.aborted) {
    return 'pending'
  }
  const finalState = await probeStageState(path, signal)
  return finalState === 'clear' ? 'settled' : finalState === 'conflict' ? 'conflict' : 'pending'
}

/**
 * Waits for an active in-process or cross-process POSIX switch on `path` (coalesced per path).
 * Returns `'aborted'` if `signal` cancelled, `'pending'` if still held after the bounded wait,
 * `'conflict'` if an unresolved rollback remains with no active lock/hold, or `'settled'`.
 */
export async function waitForAntigravityCredentialSwitchSettlement(
  path: string,
  signal?: AbortSignal
): Promise<'settled' | 'pending' | 'conflict' | 'aborted'> {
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
