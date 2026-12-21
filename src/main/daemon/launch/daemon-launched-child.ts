import { claimAndUnlinkDaemonPidFile } from './daemon-pid-cleanup'
import { parseDaemonPidOwner } from '../endpoint/identity/daemon-pid-file-parse'
import { sameEndpointIdentity } from '../endpoint/identity/daemon-endpoint-incarnation'
import { childProcessHasExited } from '@orca/process-host/process-tree-termination'
import { DaemonEndpointOwnershipError } from './daemon-endpoint-adoption'
import type { ChildProcess } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { isDurableDaemonScopeSupported } from '../process-scopes/daemon-cgroup-scope'
import { DAEMON_EXIT_ENDPOINT_OCCUPIED } from '../endpoint/publication/daemon-endpoint-ownership'
import type { DaemonEndpointIdentity } from '../protocol/daemon-hello-protocol'
import {
  resolveAotDaemonExecutablePath,
  resolveDaemonStartupTimeoutMs,
  spawnDaemonChildProcess,
  usesBunAotForDaemonChild,
  type DaemonChildSpawnOptions
} from './daemon-launched-child-spawn'
import {
  recordBunAotFallback,
  startBunAotHelperHealthProbe
} from '../../runtime/bun-aot-runtime-health'
import { parseDaemonReadyIdentity } from '../endpoint/identity/daemon-ready-identity'
import { unlinkOwnedDaemonPidFile, type DaemonProcessHandle } from './daemon-spawner'
import { takeLastDaemonExit, watchLaunchedDaemonExit } from './daemon-exit-record'

import { terminateLaunchedDaemonChild } from './daemon-child-termination'
export { terminateLaunchedDaemonChild }

const STARTUP_STDERR_MAX_BYTES = 8192

export class DaemonEndpointUnavailableError extends Error {
  constructor(
    readonly reason: string,
    options?: ErrorOptions
  ) {
    super(`Daemon could not take the endpoint: ${reason}`, options)
  }
}

/** Startup cleanup failed; the child may still be alive. */
class DaemonStartupCleanupError extends AggregateError {}

export type LaunchedDaemonChild = {
  child: ChildProcess
  identity: DaemonEndpointIdentity
}

export function launchedDaemonHandle({
  child,
  identity
}: LaunchedDaemonChild): DaemonProcessHandle {
  return {
    launchNonce: identity.launchNonce,
    observedIdentity: identity,
    shutdown: async () => {
      await terminateLaunchedDaemonChild(child)
    }
  }
}

export async function launchDaemonChild(
  options: DaemonChildSpawnOptions,
  signal?: AbortSignal
): Promise<LaunchedDaemonChild> {
  signal?.throwIfAborted()
  // Probe once: the systemd-run check need not repeat for AppImage fallbacks.
  const scopeSupported = await isDurableDaemonScopeSupported({ signal })
  signal?.throwIfAborted()
  const appImageRungs = [
    ...(options.extractedGeneration
      ? [{ from: 'the extracted AppImage copy', options: { ...options, appImage: undefined } }]
      : []),
    ...(options.appImage
      ? [{ from: 'the AppImage', options: { ...options, extractedGeneration: undefined } }]
      : [])
  ]
  const isTerminal = (e: unknown): boolean =>
    e instanceof DaemonEndpointUnavailableError ||
    e instanceof DaemonStartupCleanupError ||
    e instanceof DaemonEndpointOwnershipError
  for (const rung of appImageRungs) {
    signal?.throwIfAborted()
    try {
      // A fresh scope nonce avoids colliding with a failed attempt's lingering FUSE server.
      return await launchDaemonChildAttempt(
        { ...rung.options, launchNonce: randomUUID() },
        scopeSupported,
        signal
      )
    } catch (error) {
      if (signal?.aborted || isTerminal(error)) {
        throw error
      }
      // Try the next launch source; the current mount remains available while this window lives.
      console.warn(
        `[daemon] Launch from ${rung.from} failed, ${rung === appImageRungs.at(-1) ? 'retrying from the current mount' : 'falling back'}:`,
        error instanceof Error ? error.message : String(error)
      )
    }
  }
  let directOptions = {
    ...options,
    relocatedAotRuntimePath: await resolveAotDaemonExecutablePath(options),
    appImage: undefined,
    extractedGeneration: undefined
  }
  for (;;) {
    signal?.throwIfAborted()
    const attemptedBunAot = usesBunAotForDaemonChild(directOptions)
    try {
      return await launchDaemonChildInEitherScope(directOptions, scopeSupported, signal)
    } catch (error) {
      if (
        signal?.aborted ||
        directOptions.disableDesktopBunAot ||
        !attemptedBunAot ||
        isTerminal(error)
      ) {
        throw error
      }
      console.warn(
        '[daemon] Bun AOT launch failed; falling back to standard runtime:',
        error instanceof Error ? error.message : String(error)
      )
      recordBunAotFallback('daemon', 'launch_failed')
      directOptions = { ...directOptions, disableDesktopBunAot: true, launchNonce: randomUUID() }
    }
  }
}

/** Scope setup can fail after its capability probe; retry unscoped unless another daemon owns the endpoint. */
async function launchDaemonChildInEitherScope(
  options: DaemonChildSpawnOptions,
  scopeSupported: boolean,
  signal?: AbortSignal
): Promise<LaunchedDaemonChild> {
  if (!scopeSupported) {
    return launchDaemonChildAttempt(options, false, signal)
  }
  try {
    return await launchDaemonChildAttempt(options, true, signal)
  } catch (error) {
    if (
      signal?.aborted ||
      error instanceof DaemonEndpointUnavailableError ||
      error instanceof DaemonEndpointOwnershipError
    ) {
      // Let the caller adopt the winner instead of launching another child into the same race.
      throw error
    }
    console.warn(
      '[daemon] durable cgroup-scope launch failed, retrying without cgroup isolation:',
      error instanceof Error ? error.message : String(error)
    )
    return launchDaemonChildAttempt(options, false, signal)
  }
}

async function launchDaemonChildAttempt(
  options: DaemonChildSpawnOptions,
  useDurableScope: boolean,
  signal?: AbortSignal
): Promise<LaunchedDaemonChild> {
  signal?.throwIfAborted()
  options.beforeSpawn?.()
  const { pidPath, launchNonce } = options
  const healthProbe = startBunAotHelperHealthProbe('daemon', usesBunAotForDaemonChild(options))
  const child = spawnDaemonChildProcess(options, useDurableScope)

  // Bound startup stderr while retaining the crash tail.
  let startupStderr = ''
  let collectingStderr = true
  const onStartupStderr = (chunk: Buffer): void => {
    if (!collectingStderr) {
      return
    }
    startupStderr += chunk.toString('utf8')
    if (startupStderr.length > STARTUP_STDERR_MAX_BYTES) {
      startupStderr = startupStderr.slice(-STARTUP_STDERR_MAX_BYTES)
    }
  }
  child.stderr?.on('data', onStartupStderr)
  // A live stderr pipe retains the parent event loop and blocks Electron exit.
  const releaseStderr = (): void => {
    collectingStderr = false
    child.stderr?.off('data', onStartupStderr)
    child.stderr?.destroy()
  }

  let launchedIdentity: DaemonEndpointIdentity | null = null
  let endpointOccupied = false
  const startupSignal = new Promise<void>((resolve, reject) => {
    let timer: ReturnType<typeof setTimeout> | undefined
    let settled = false
    function cleanupStartupListeners(): void {
      if (timer) {
        clearTimeout(timer)
      }
      child.off('message', onReadyMessage)
      child.off('error', onStartupError)
      child.off('exit', onStartupExit)
    }
    async function fail(error: Error): Promise<void> {
      if (settled) {
        return
      }
      settled = true
      cleanupStartupListeners()
      const stderrTail = startupStderr.trim()
      if (stderrTail) {
        console.warn(`[daemon] startup failed; captured stderr tail:\n${stderrTail}`)
      }
      releaseStderr()
      const startupError = stderrTail
        ? new Error(`${error.message}\nDaemon stderr (tail):\n${stderrTail}`)
        : error
      try {
        await terminateLaunchedDaemonChild(child)
      } catch (cleanupError) {
        reject(
          new DaemonStartupCleanupError(
            [startupError, cleanupError],
            'Daemon startup and child cleanup both failed'
          )
        )
        return
      }
      // Before self-report, child.pid is all we have; PID and nonce must both match before unlinking.
      const childPid = child.pid
      if (childPid !== undefined && childPid > 0) {
        unlinkOwnedDaemonPidFile(pidPath, childPid, launchNonce)
      }
      reject(startupError)
    }
    function onReadyMessage(msg: unknown): void {
      if (!msg || typeof msg !== 'object') {
        return
      }
      const type = 'type' in msg ? msg.type : undefined
      if (type === 'endpoint-unavailable') {
        // Preserve the endpoint-race outcome so the launcher can adopt the winner.
        const reason = 'reason' in msg && typeof msg.reason === 'string' ? msg.reason : 'occupied'
        endpointOccupied = reason === 'occupied'
        void fail(new Error(`Daemon could not take the endpoint: ${reason}`))
        return
      }
      if (type === 'ready') {
        if (settled) {
          return
        }
        // Match hello against the daemon's own identity; child.pid may still identify a wrapper.
        const readyIdentity = parseDaemonReadyIdentity(msg)
        if (!readyIdentity) {
          void fail(new Error('Daemon readiness identity is incomplete'))
          return
        }
        launchedIdentity = {
          ...readyIdentity,
          launchNonce
        }
        settled = true
        // Release listeners so they do not retain the launch closure.
        cleanupStartupListeners()
        // Release parent event-loop references while the detached daemon keeps running.
        releaseStderr()
        child.disconnect()
        child.unref()
        watchLaunchedDaemonExit(child, launchedIdentity)
        healthProbe.markReady(readyIdentity.pid)
        resolve()
      }
    }

    function onStartupError(err: Error): void {
      void fail(err)
    }

    function onStartupExit(code: number | null): void {
      if (code === DAEMON_EXIT_ENDPOINT_OCCUPIED) {
        // Exit may settle this wait before the occupied-endpoint IPC notification arrives.
        endpointOccupied = true
      }
      void fail(new Error(`Daemon exited during startup with code ${code}`))
    }

    timer = setTimeout(() => {
      void fail(new Error('Daemon startup timed out'))
    }, resolveDaemonStartupTimeoutMs(options.startupTimeoutMs))

    child.on('message', onReadyMessage)
    child.on('error', onStartupError)
    child.on('exit', onStartupExit)
  })

  try {
    await startupSignal
  } catch (error) {
    if (endpointOccupied) {
      throw new DaemonEndpointUnavailableError('occupied', { cause: error })
    }
    throw error
  }
  if (!launchedIdentity) {
    throw new Error('Daemon readiness identity is incomplete')
  }
  return { child, identity: launchedIdentity }
}

export async function cleanupFailedChildLease(
  launched: LaunchedDaemonChild,
  pidPath: string,
  error: unknown
): Promise<boolean> {
  const removeExitedPidRecord = () =>
    claimAndUnlinkDaemonPidFile(pidPath, (contents) => {
      const owner = parseDaemonPidOwner(contents)
      return !!owner && sameEndpointIdentity(owner, launched.identity)
    })
  let terminatedBySignal = false
  if (error instanceof DaemonEndpointOwnershipError) {
    terminatedBySignal = await terminateLaunchedDaemonChild(launched.child)
    if (terminatedBySignal) {
      takeLastDaemonExit(undefined, launched.identity)
    }
  } else if (!childProcessHasExited(launched.child)) {
    launched.child.once('exit', () => void removeExitedPidRecord())
    return false
  }
  await removeExitedPidRecord()
  return terminatedBySignal
}
