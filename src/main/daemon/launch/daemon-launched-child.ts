import { DaemonEndpointOwnershipError } from './daemon-endpoint-adoption'
import type { ChildProcess } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { dirname } from 'node:path'
import { isDurableDaemonScopeSupported } from '../process-scopes/daemon-cgroup-scope'
import {
  daemonEndpointUnavailableReasonForExit,
  parseDaemonEndpointUnavailableReason
} from '../endpoint/publication/daemon-endpoint-ownership'
import type { DaemonEndpointIdentity } from '../protocol/daemon-hello-protocol'
import {
  daemonBunAotRole,
  resolveAotDaemonExecutablePath,
  spawnDaemonChildProcess,
  type DaemonChildSpawnOptions
} from './daemon-launched-child-spawn'
import { nodeHostAfter } from '../executable-host/linux/orcad-bun-daemon'
import { appImageLaunchRungs } from './daemon-appimage-launch-rungs'
import { recordClassifiedDaemonBunAotFallback } from '../../bun-runtime/bun-aot-circuit-breaker'
import { isJitDaemonStartupTimeout, resolveDaemonStartupTimeoutMs } from './daemon-startup-timeout'
import { loadDaemonSocketBindRefusal } from '../endpoint/publication/daemon-unix-socket-path'
import { markDaemonReady, startDaemonHealthProbe } from '../observability/daemon-runtime-health'
import { parseDaemonReadyIdentity } from '../endpoint/identity/daemon-ready-identity'
import { unlinkOwnedDaemonPidFile, type DaemonProcessHandle } from './daemon-spawner'
import { DaemonStartError } from './daemon-start-error'
import { watchLaunchedDaemonExit } from './daemon-exit-record'

import { removeBunDaemonRun } from './bun-daemon-run-record'
import { getDaemonRuntimeDirPath } from './daemon-launch-paths'
import { terminateLaunchedDaemonChild } from './daemon-child-termination'
import { errorMessage } from '#shared/errors/error-message'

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
      await terminateReadyDaemonChild({ child, identity })
    }
  }
}

export const terminateReadyDaemonChild = ({
  child,
  identity
}: LaunchedDaemonChild): Promise<boolean> =>
  terminateLaunchedDaemonChild(child, () =>
    removeBunDaemonRun(getDaemonRuntimeDirPath(), identity.launchNonce)
  )

export async function launchDaemonChild(
  options: DaemonChildSpawnOptions,
  signal?: AbortSignal
): Promise<LaunchedDaemonChild> {
  signal?.throwIfAborted()
  // Probe once: the systemd-run check need not repeat for AppImage fallbacks.
  const scopeSupported = await isDurableDaemonScopeSupported({ signal })
  signal?.throwIfAborted()
  const appImageRungs = appImageLaunchRungs(options)
  // No runtime or scope can bind a refused path, and the failure says nothing about Bun.
  const isTerminal = async (e: unknown): Promise<boolean> =>
    e instanceof DaemonEndpointUnavailableError ||
    e instanceof DaemonStartupCleanupError ||
    e instanceof DaemonEndpointOwnershipError ||
    (await loadDaemonSocketBindRefusal(dirname(options.socketPath)))
  for (const rung of appImageRungs) {
    signal?.throwIfAborted()
    const attemptStartedAt = performance.now()
    try {
      // A fresh scope nonce avoids colliding with a failed attempt's lingering FUSE server.
      return await launchDaemonChildAttempt(
        { ...rung.options, launchNonce: randomUUID() },
        scopeSupported,
        signal
      )
    } catch (error) {
      if (signal?.aborted || (await isTerminal(error))) {
        throw error
      }
      if (rung.options.extractedGeneration?.bunRuntimePath) {
        recordClassifiedDaemonBunAotFallback(
          error,
          attemptStartedAt,
          options.forkEntryPath,
          'jit_daemon'
        )
      }
      // Try the next launch source; the current mount remains available while this window lives.
      console.warn(
        `[daemon] Launch from ${rung.from} failed, ${rung === appImageRungs.at(-1) ? 'retrying from the current mount' : 'falling back'}:`,
        errorMessage(error)
      )
    }
  }
  let directOptions: DaemonChildSpawnOptions = {
    ...options,
    relocatedAotRuntimePath: await resolveAotDaemonExecutablePath(options),
    appImage: undefined,
    extractedGeneration: undefined
  }
  for (;;) {
    signal?.throwIfAborted()
    const bunRole = daemonBunAotRole(directOptions)
    // A download or policy change must not move this attempt to Bun after its fallback was ruled out.
    directOptions.disableDesktopBunAot ||= bunRole === null
    const attemptStartedAt = performance.now()
    try {
      return await launchDaemonChildInEitherScope(directOptions, scopeSupported, signal)
    } catch (error) {
      if (
        signal?.aborted ||
        directOptions.disableDesktopBunAot ||
        !bunRole ||
        (await isTerminal(error))
      ) {
        throw error
      }
      console.warn(
        '[daemon] Bun AOT launch failed; falling back to standard runtime:',
        errorMessage(error)
      )
      recordClassifiedDaemonBunAotFallback(error, attemptStartedAt, options.forkEntryPath, bunRole)
      const node = await nodeHostAfter('start_failed', directOptions)
      directOptions = {
        ...directOptions,
        ...(node ? { ...node, forkEntryPath: node.entryPath } : {}),
        disableDesktopBunAot: true,
        launchNonce: randomUUID()
      }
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
      error instanceof DaemonEndpointOwnershipError ||
      isJitDaemonStartupTimeout(error, daemonBunAotRole(options)) ||
      (await loadDaemonSocketBindRefusal(dirname(options.socketPath)))
    ) {
      // Let the caller adopt the winner instead of launching another child into the same race.
      throw error
    }
    console.warn(
      '[daemon] durable cgroup-scope launch failed, retrying without cgroup isolation:',
      errorMessage(error)
    )
    // Its own nonce, so stopping this attempt can't erase the first one's crash record.
    return launchDaemonChildAttempt({ ...options, launchNonce: randomUUID() }, false, signal)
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
  const bunRole = daemonBunAotRole(options)
  const healthProbe = startDaemonHealthProbe(options, bunRole)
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
  let endpointUnavailableReason: 'occupied' | 'lost' | 'inconclusive' | null = null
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
        ? new Error(`${error.message}\nDaemon stderr (tail):\n${stderrTail}`, { cause: error })
        : error
      try {
        // Killed here, so its record would count as a crash; one that exited by itself keeps it.
        if (await terminateLaunchedDaemonChild(child)) {
          await removeBunDaemonRun(getDaemonRuntimeDirPath(), launchNonce)
        }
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
        const reason = 'reason' in msg ? parseDaemonEndpointUnavailableReason(msg.reason) : null
        endpointUnavailableReason = reason ?? 'inconclusive'
        void fail(new Error(`Daemon could not take the endpoint: ${endpointUnavailableReason}`))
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
        launchedIdentity = { ...readyIdentity, launchNonce }
        settled = true
        cleanupStartupListeners()
        releaseStderr()
        child.disconnect()
        child.unref()
        watchLaunchedDaemonExit(child, launchedIdentity)
        markDaemonReady(healthProbe, launchedIdentity, child)
        resolve()
      }
    }
    const onStartupError = (err: Error): void => void fail(err)
    function onStartupExit(code: number | null): void {
      endpointUnavailableReason = daemonEndpointUnavailableReasonForExit(
        code,
        endpointUnavailableReason
      )
      void fail(
        new DaemonStartError('child_exited', `Daemon exited during startup with code ${code}`)
      )
    }
    timer = setTimeout(
      () => void fail(new DaemonStartError('child_timeout', 'Daemon startup timed out')),
      resolveDaemonStartupTimeoutMs(options.startupTimeoutMs, bunRole)
    )

    child.on('message', onReadyMessage)
    child.on('error', onStartupError)
    child.on('exit', onStartupExit)
  })

  try {
    await startupSignal
  } catch (error) {
    if (endpointUnavailableReason) {
      throw new DaemonEndpointUnavailableError(endpointUnavailableReason, { cause: error })
    }
    throw error
  }
  if (!launchedIdentity) {
    throw new Error('Daemon readiness identity is incomplete')
  }
  return { child, identity: launchedIdentity }
}
