import type { ChildProcess, ChildProcessWithoutNullStreams } from 'node:child_process'
import { resolveSpawn } from './spawn-resolution'
import { hasSpawnObserver, notifySpawnObserver } from './spawn-observer'
import { spawnNativeProcess } from './native-process-spawn'
import type { NativeExecutableSelection } from './native-executable-resolution'
import {
  isBareWindowsExecutable,
  resolveWindowsPathExecutableAsync
} from './windows-path-executable'
import {
  DEFAULT_PROCESS_TIMEOUT_MS,
  type LaunchedProcess,
  type PipedProcessSpec,
  type ProcessResult,
  type ProcessSpec
} from './process-spec'
import { assertWslDistroAllowed } from './wsl-distro-allowlist'
import { assertWslNotLatchedAbsent } from './wsl-not-installed-latch'

/** Callers own stream error handling; unhandled stream errors can crash the host process.
 * A selection from resolveAsync spares this thread the synchronous PATH lookup. */
export function spawnProcess(
  spec: PipedProcessSpec,
  selection?: NativeExecutableSelection
): ChildProcessWithoutNullStreams
export function spawnProcess(spec: ProcessSpec, selection?: NativeExecutableSelection): ChildProcess
export function spawnProcess(
  spec: ProcessSpec,
  selection?: NativeExecutableSelection
): ChildProcess {
  const resolved = resolveSpawn(spec, process.platform)
  return spawnNativeProcess(
    resolved.file,
    resolved.args,
    resolved.options,
    selection?.program === resolved.file ? selection : undefined,
    hasSpawnObserver() ? notifySpawnObserver : undefined
  )
}

export type ProcessLauncher = (
  spec: ProcessSpec,
  outputCapture?: 'head' | 'tail'
) => LaunchedProcess | null

// Main installs this; daemon, relay, and CLI cannot depend on main code.
let defaultLauncher: ProcessLauncher | null = null

/** runProcess uses it for specs without their own launch; returning null spawns on this thread. */
export function setDefaultProcessLauncher(next: ProcessLauncher | null): void {
  defaultLauncher = next
}

export function launchWithDefaultProcessLauncher(
  spec: ProcessSpec,
  outputCapture: 'head' | 'tail' = 'head'
): LaunchedProcess | null {
  return spec.launch
    ? spec.launch(spec, outputCapture)
    : (defaultLauncher?.(spec, outputCapture) ?? null)
}

const directSpawnSpecs = new WeakSet<ProcessSpec>()

export type PendingWindowsSpawn = (
  reportTerminated: () => void,
  runDirect: (resolved: ProcessSpec) => Promise<ProcessResult>
) => Promise<ProcessResult>

function awaitPendingWindowsSpec(
  spec: ProcessSpec,
  pending: Promise<ProcessSpec>,
  reportTerminated: () => void,
  runDirect: (resolved: ProcessSpec) => Promise<ProcessResult>
): Promise<ProcessResult> {
  const budgetMs = spec.timeoutMs === null ? null : (spec.timeoutMs ?? DEFAULT_PROCESS_TIMEOUT_MS)
  const deadline = budgetMs === null ? null : Date.now() + budgetMs
  return new Promise<ProcessResult>((resolve, reject) => {
    let settled = false
    let timer: ReturnType<typeof setTimeout> | undefined
    const done = (act: () => void): void => {
      if (settled) {
        return
      }
      settled = true
      clearTimeout(timer)
      spec.signal?.removeEventListener('abort', onAbort)
      act()
    }
    const finishEarly = (timedOut: boolean): void =>
      done(() => {
        reportTerminated()
        resolve({ code: null, signal: null, stdout: '', stderr: '', timedOut })
      })
    const onAbort = (): void => finishEarly(false)
    spec.signal?.addEventListener('abort', onAbort, { once: true })
    if (spec.signal?.aborted) {
      return onAbort()
    }
    if (budgetMs !== null) {
      timer = setTimeout(() => finishEarly(true), budgetMs)
      timer.unref?.()
    }
    pending.then(
      (next) => {
        const remaining = deadline === null ? null : deadline - Date.now()
        if (remaining !== null && remaining <= 0) {
          return finishEarly(true)
        }
        done(() => {
          const directSpec: ProcessSpec = { ...next, timeoutMs: remaining }
          directSpawnSpecs.add(directSpec)
          resolve(runDirect(directSpec))
        })
      },
      (error) =>
        done(() => {
          reportTerminated()
          reject(error)
        })
    )
  })
}

export function launchOrSpawnProcess(
  spec: ProcessSpec,
  outputCapture: 'head' | 'tail' = 'head'
):
  | { launched: LaunchedProcess | null; child: ChildProcess; pending?: undefined }
  | { launched: null; child?: undefined; pending: PendingWindowsSpawn } {
  if (directSpawnSpecs.delete(spec)) {
    return { launched: null, child: spawnProcess(spec) }
  }
  const launched = launchWithDefaultProcessLauncher(spec, outputCapture)
  if (!launched && process.platform === 'win32' && isBareWindowsExecutable(spec.program)) {
    assertWslNotLatchedAbsent(spec.program)
    assertWslDistroAllowed(spec.program, spec.args ?? [])
    const lookup = resolveWindowsPathExecutableAsync(spec.program, spec.env ?? process.env).then(
      (program) => ({ ...spec, program })
    )
    return {
      launched: null,
      pending: (reportTerminated, runDirect) =>
        awaitPendingWindowsSpec(spec, lookup, reportTerminated, runDirect)
    }
  }
  return { launched, child: launched?.child ?? spawnProcess(spec) }
}

/** Best-effort root termination; tree termination is handled separately. */
export function terminateChild(child: ChildProcess, signal?: NodeJS.Signals): void {
  try {
    child.kill(signal)
  } catch {
    /* already gone */
  }
}
