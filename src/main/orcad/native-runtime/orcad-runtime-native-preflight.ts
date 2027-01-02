import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { ORCAD_WATCHER_READINESS_TIMEOUT } from '#shared/remote-runtime/orcad-lifecycle/orcad-startup-failure'
import {
  PtySpawnHealthTimeoutError,
  PTY_SPAWN_HEALTH_TIMEOUT_MS,
  runPtySpawnHealthProbe
} from '../../daemon/pty-subprocess/spawn-preflight'
import { shutdownSharedRustPtyHostClient } from '../../pty/rust-pty-host/pty-backend'
import { WatcherProcessSupervisor } from '../../filesystem/watcher-process/supervision/parcel-watcher-process-supervisor'
import { awaitRustSidecarProbe } from '../../filesystem/watcher-process/child-lifecycle/parcel-watcher-child-launch'
import { isWatcherProcessFailure } from '../../filesystem/watcher-process/parcel-watcher-process-failure'
import { resolveWatcherProcessEntryPath } from '../../filesystem/watcher-process/parcel-watcher-entry-path'
import { resolveOrcadInstallRoot } from '../host-runtime/orcad-app-paths'
import {
  isWindowsProcessTableAvailable,
  isWindowsProcessStartTimeAvailable,
  readWindowsProcessCreationTime,
  readWindowsProcessIdentityTableFresh
} from '../../windows/windows-process-table'
import { WindowsProcessTableTimeoutError } from '../../windows/windows-process-table-timeout-error'

// Antivirus and cold arm64 conpty startup can exceed the steady-state budget.
const WINDOWS_FIRST_PTY_PROBE_TIMEOUT_MS = 15_000
// A busy host's first watcher start can exceed 5 s, and failing here rejects the whole install.
const WATCHER_READINESS_TIMEOUT_MS = 15_000

export async function preflightOrcadNativeRuntime(
  options: { nativeFeatures?: boolean } = {}
): Promise<void> {
  if (process.platform === 'win32') {
    await preflightWindowsProcessIdentity()
  }
  // Runtime health checks can degrade independently; artifact qualification remains strict.
  if (options.nativeFeatures === false) {
    return
  }
  // Exercises the active PTY backend (thin Rust orca-terminal-host or node-pty fallback).
  try {
    await probePtySpawn()
  } finally {
    await shutdownSharedRustPtyHostClient()
  }
  // Ensure the async Rust sidecar probe settles before the first watcher subscribe.
  const rustSidecar = await awaitRustSidecarProbe()
  const directory = await mkdtemp(join(tmpdir(), 'orca-native-ready-'))
  const supervisor = new WatcherProcessSupervisor({
    ...(rustSidecar
      ? {}
      : { entryPath: resolveWatcherProcessEntryPath(resolveOrcadInstallRoot(), false) }),
    useInProcessVitestFallback: false
  })
  const cancellation = new AbortController()
  let subscription: { unsubscribe(): Promise<void> } | undefined
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    let resolveDelivery: () => void = () => {}
    let rejectDelivery: (error: unknown) => void = () => {}
    const delivered = new Promise<void>((resolve, reject) => {
      resolveDelivery = resolve
      rejectDelivery = reject
    })
    // Observe early rejection while subscribe is still pending.
    void delivered.catch(() => {})
    timer = setTimeout(() => {
      const error = new Error(ORCAD_WATCHER_READINESS_TIMEOUT)
      cancellation.abort(error)
      rejectDelivery(error)
    }, WATCHER_READINESS_TIMEOUT_MS)
    try {
      subscription = await supervisor.subscribe(
        directory,
        (error, events) => {
          if (error) {
            rejectDelivery(error)
          } else if (events.some((event) => event.path === join(directory, 'ready'))) {
            resolveDelivery()
          }
        },
        process.platform === 'win32' ? { backend: 'windows' } : {},
        {
          signal: cancellation.signal,
          subscribeTimeoutMs: WATCHER_READINESS_TIMEOUT_MS,
          onTerminalError: rejectDelivery
        }
      )
    } catch (error) {
      // The supervisor reports our own abort as a generic failure; surface why we aborted.
      throw isWatcherProcessFailure(error) && error.code === 'subscribe_aborted'
        ? withInotifyHint(cancellation.signal.reason)
        : error
    }
    await writeFile(join(directory, 'ready'), '')
    await delivered
  } finally {
    clearTimeout(timer)
    try {
      await subscription?.unsubscribe()
    } finally {
      supervisor.dispose()
      await rm(directory, { recursive: true, force: true })
    }
  }
}

// A Linux watcher with no free inotify instance hangs in subscribe() instead of failing with EMFILE.
function withInotifyHint(reason: unknown): unknown {
  if (process.platform !== 'linux' || !(reason instanceof Error)) {
    return reason
  }
  return new Error(
    `${reason.message}; the inotify instance limit (fs.inotify.max_user_instances) may be exhausted. ` +
      'Raise it in /etc/sysctl.d to persist (a plain sysctl -w is lost when WSL or the host restarts)'
  )
}

async function probePtySpawn(): Promise<void> {
  const firstTimeoutMs =
    process.platform === 'win32' ? WINDOWS_FIRST_PTY_PROBE_TIMEOUT_MS : PTY_SPAWN_HEALTH_TIMEOUT_MS
  try {
    await runPtySpawnHealthProbe(firstTimeoutMs)
  } catch (error) {
    if (!(error instanceof PtySpawnHealthTimeoutError)) {
      throw error
    }
    await runPtySpawnHealthProbe(PTY_SPAWN_HEALTH_TIMEOUT_MS)
  }
}

async function preflightWindowsProcessIdentity(): Promise<void> {
  if (!isWindowsProcessTableAvailable() || !isWindowsProcessStartTimeAvailable()) {
    throw new Error('The bundled Windows process table must support process creation times')
  }
  let created: number | null | undefined
  try {
    const rows = await readWindowsProcessIdentityTableFresh()
    created = rows.find((row) => row.pid === process.pid)?.creationTimeMs
  } catch (error) {
    // Only timeouts may fall back; permission failures would invalidate later liveness checks.
    if (!(error instanceof WindowsProcessTableTimeoutError)) {
      throw error
    }
    created = readWindowsProcessCreationTime(process.pid)
    if (created === null) {
      throw error
    }
  }
  if (
    created === undefined ||
    created === null ||
    !Number.isFinite(created) ||
    created <= 0 ||
    created > Date.now()
  ) {
    throw new Error('The bundled Windows process table could not identify this process')
  }
}
