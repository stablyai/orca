import { constants as fsConstants } from 'node:fs'
import { access } from 'node:fs/promises'
import { isBunStandaloneRuntime } from '../../../../../shared/runtime/bun-compiled-executable'
import {
  currentWorkerEntryLayout,
  type WorkerEntryLayout
} from '../../../../worker-threads/worker-thread-entry-path'
import { rustHelperBinaryCandidates } from '../../../../native-binaries/rust-helper-binary-candidates'

let probedRustSidecarPath: string | null = null
let rustSidecarProbePromise: Promise<string | null> | null = null
let rustSidecarProbeSettled = false
let rustSidecarDisabledAfterFailure = false

export function resetRustSidecarStateForTest(): void {
  rustSidecarDisabledAfterFailure = false
}

export function disableRustSidecarAfterFailure(): void {
  // Standalone Bun topod excludes @parcel/watcher, so topo-sidecar is its sole watcher backend.
  if (isBunStandaloneRuntime()) {
    return
  }
  rustSidecarDisabledAfterFailure = true
}

export function isRustSidecarDisabledAfterFailure(): boolean {
  return rustSidecarDisabledAfterFailure
}

export function isRustSidecarEnabled(): boolean {
  if (isBunStandaloneRuntime()) {
    return true
  }
  return process.env.TOPO_USE_RUST_WATCHER !== '0'
}

export function rustSidecarCandidates(
  layout: WorkerEntryLayout = currentWorkerEntryLayout(__dirname)
): string[] {
  return rustHelperBinaryCandidates('topo-sidecar', layout)
}

function startRustSidecarProbe(): Promise<string | null> {
  if (rustSidecarProbePromise) {
    return rustSidecarProbePromise
  }
  const mode = process.platform === 'win32' ? fsConstants.F_OK : fsConstants.X_OK
  rustSidecarProbePromise = (async () => {
    try {
      for (const candidate of rustSidecarCandidates()) {
        try {
          await access(candidate, mode)
          probedRustSidecarPath = candidate
          return candidate
        } catch {
          // Try next candidate path.
        }
      }
      return null
    } finally {
      rustSidecarProbeSettled = true
    }
  })()
  return rustSidecarProbePromise
}

export function waitForRustSidecarBeforeLaunch<T>(
  allowRustSidecar: boolean,
  next: () => Promise<T>,
  options?: { signal?: AbortSignal; disposeSignal?: AbortSignal }
): Promise<T> | null {
  if (
    !allowRustSidecar ||
    !isRustSidecarEnabled() ||
    rustSidecarDisabledAfterFailure ||
    process.env.TOPO_SIDECAR_BIN ||
    rustSidecarProbeSettled
  ) {
    return null
  }
  const probe = startRustSidecarProbe()
  const signals = [options?.signal, options?.disposeSignal].filter(
    (s): s is AbortSignal => s !== undefined
  )
  if (signals.some((s) => s.aborted)) {
    return null
  }
  if (signals.length === 0) {
    return probe.then(next)
  }
  return new Promise<void>((resolve) => {
    let settled = false
    const done = (): void => {
      if (settled) {
        return
      }
      settled = true
      for (const sig of signals) {
        sig.removeEventListener('abort', done)
      }
      resolve()
    }
    for (const sig of signals) {
      sig.addEventListener('abort', done, { once: true })
    }
    void probe.then(done, done)
  }).then(next)
}

export function awaitRustSidecarProbe(): Promise<string | null> {
  if (!isRustSidecarEnabled() || rustSidecarDisabledAfterFailure) {
    return Promise.resolve(null)
  }
  if (process.env.TOPO_SIDECAR_BIN) {
    return Promise.resolve(process.env.TOPO_SIDECAR_BIN)
  }
  return startRustSidecarProbe()
}

if (isRustSidecarEnabled()) {
  void startRustSidecarProbe()
}

export function resolveRustSidecarPath(allowRustSidecar: boolean): string | null {
  if (!allowRustSidecar || !isRustSidecarEnabled() || rustSidecarDisabledAfterFailure) {
    return null
  }
  if (process.env.TOPO_SIDECAR_BIN) {
    return process.env.TOPO_SIDECAR_BIN
  }
  startRustSidecarProbe()
  return probedRustSidecarPath
}
