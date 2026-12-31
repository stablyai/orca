import type { ClaudeBackgroundFailedExit } from '#shared/text-generation/launch/claude-background-run-isolation'
import type { ProviderProcessSpawner } from '../../provider-process/provider-process-spawn'
import { StringDecoder } from 'node:string_decoder'
import { withTimeout } from '#shared/concurrency/promise-timeout-fallback'

import { createOutputSink } from '@orca/process-host/bounded-output-sink'
import { onHostShutdown } from '../../host/host-shutdown-state'
import { spawnManagedProviderProcess } from '../../provider-process/managed-provider-process'
import { awaitProviderChildSpawn } from '../../provider-process/provider-child'
import type { ProviderProcessClosePolicy } from '../../provider-process/provider-process-close'
import type { ProviderProcessLaunch } from '../../provider-process/provider-process-launch'
import { PROVIDER_SUPERVISOR_MAX_STOP_MS } from '../../provider-process/provider-process-supervisor'
import { providerLaunchFailed } from '../../provider-process/provider-executable-missing'
import { withLostProviderOutcome } from '../../provider-process/provider-process-exit-status'
import { providerStderrDetail } from '../../provider-process/provider-stderr-tail'
import { isAbandonedWorkerChildError } from '../../worker-thread-child-process/worker-thread-child-process'
import { modelCatalogWorkerSpawner } from './agent-model-catalog-worker-spawn'
import { agentSessionFailureFact } from '#shared/agent-session/failures/agent-session-failure'
import { agentSessionFailureWords } from '#shared/agent-session/failures/agent-session-failure-words'
import { recoverHiddenProbeCwd } from '../../lib/hidden-probe-cwd'

// Allow cold network-backed listings; timed-out pickers retain their existing catalog.
export const AGENT_MODEL_CATALOG_PROBE_TIMEOUT_MS = 15_000
export const AGENT_MODEL_CATALOG_PROBE_MAX_OUTPUT_BYTES = 8 * 1024 * 1024
const UNSUPERVISED_GRACEFUL_EXIT_MS = 1_500
const FORCED_EXIT_MS = 1_000

export type AgentModelCatalogProbeFailure =
  | 'timeout'
  | 'output-overflow'
  | 'exit'
  | 'spawn'
  | 'stopped'

export class AgentModelCatalogProbeError extends Error {
  constructor(
    message: string,
    readonly reason: AgentModelCatalogProbeFailure,
    readonly executableMissing = false,
    readonly failedExit?: ClaudeBackgroundFailedExit
  ) {
    super(message)
    this.name = 'AgentModelCatalogProbeError'
  }
}

function probeClosePolicy(supervised: boolean): ProviderProcessClosePolicy {
  return {
    gracefulExitMs: supervised ? PROVIDER_SUPERVISOR_MAX_STOP_MS : UNSUPERVISED_GRACEFUL_EXIT_MS,
    forcedExitMs: FORCED_EXIT_MS,
    signalSupervisorOnClose: true
  }
}

export type AgentModelCatalogListingLaunch = ProviderProcessLaunch & {
  /** End stdin after the request; absent requests still receive immediate EOF. */
  stdin?: string
}

export type AgentModelCatalogRunnerOptions = {
  site: string
  timeoutMs?: number | null
  maxOutputBytes?: number
  signal?: AbortSignal
  spawnImpl?: ProviderProcessSpawner
  platform?: NodeJS.Platform
  inheritedEnv?: NodeJS.ProcessEnv
  /** Finish required replies even when an optional control request never completes. */
  partialOutput?: { ready: (stdout: string) => boolean; timeoutMs: number }
  onOutput?: (chunk: string) => void
  completeOutput?: () => boolean
}

/** Bound the listing and await child teardown before success, failure or cancellation settles. */
export async function runAgentModelCatalogListing(
  launch: AgentModelCatalogListingLaunch,
  options: AgentModelCatalogRunnerOptions
): Promise<string> {
  const attempt = await runAgentModelCatalogListingOnce(launch, options)
  if (attempt.ok) {
    return attempt.output
  }
  if (!options.signal?.aborted && attempt.spawnError !== undefined) {
    const recoveredCwd = await recoverHiddenProbeCwd(launch.cwd, attempt.spawnError)
    if (recoveredCwd !== null) {
      const retry = await runAgentModelCatalogListingOnce({ ...launch, cwd: recoveredCwd }, options)
      if (retry.ok) {
        return retry.output
      }
      throw retry.error
    }
  }
  throw attempt.error
}

async function runAgentModelCatalogListingOnce(
  launch: AgentModelCatalogListingLaunch,
  options: AgentModelCatalogRunnerOptions
): Promise<{ ok: true; output: string } | { ok: false; error: unknown; spawnError?: Error }> {
  const timeoutMs =
    options.timeoutMs === undefined ? AGENT_MODEL_CATALOG_PROBE_TIMEOUT_MS : options.timeoutMs
  throwIfStopped(options.signal, launch.command)
  const spawnImpl = options.spawnImpl ?? modelCatalogWorkerSpawner(options.platform)
  const managed = spawnManagedProviderProcess(launch, {
    site: options.site,
    // Request EOF completes input without requesting process shutdown.
    lifetime: 'one-shot',
    policy: probeClosePolicy,
    ...(spawnImpl ? { spawnImpl } : {}),
    ...(options.platform ? { platform: options.platform } : {}),
    ...(options.inheritedEnv ? { inheritedEnv: options.inheritedEnv } : {})
  })
  const progressDecoder = options.onOutput ? new StringDecoder('utf8') : undefined
  const { child } = managed
  const output = createOutputSink(
    options.maxOutputBytes ?? AGENT_MODEL_CATALOG_PROBE_MAX_OUTPUT_BYTES
  )
  const stderrDetail = (): string => providerStderrDetail(managed.stderrTail())
  let timer: ReturnType<typeof setTimeout> | undefined
  let partialTimer: ReturnType<typeof setTimeout> | undefined
  let spawnError: Error | undefined
  let settled = false
  let onAbort = (): void => {}
  let unsubscribeShutdown = (): void => {}
  try {
    const text = await new Promise<string>((resolve, reject) => {
      const resolveOnce = (value: string): void => {
        settled = true
        resolve(value)
      }
      const rejectOnce = (error: unknown): void => {
        settled = true
        reject(error)
      }
      const fail = (
        message: string,
        reason: AgentModelCatalogProbeFailure,
        failedExit?: ClaudeBackgroundFailedExit
      ): void =>
        rejectOnce(
          withLostProviderOutcome(
            new AgentModelCatalogProbeError(
              message,
              reason,
              reason === 'spawn' && managed.executableMissing,
              failedExit
            ),
            child
          )
        )
      // Required replies already in hand outlive an optional reply that runs out of time or room.
      const failUnlessReady = (message: string, reason: AgentModelCatalogProbeFailure): void =>
        partialTimer === undefined ? fail(message, reason) : resolveOnce(output.text())
      onAbort = () =>
        isAgentModelCatalogWorkTimeout(options.signal)
          ? failUnlessReady(`${launch.command} listing timed out`, 'timeout')
          : fail(`${launch.command} listing stopped`, 'stopped')
      options.signal?.addEventListener('abort', onAbort, { once: true })
      unsubscribeShutdown = onHostShutdown(() =>
        fail(`${launch.command} listing stopped`, 'stopped')
      )
      const armTimer = (): void => {
        if (settled || timeoutMs === null || timer !== undefined) {
          return
        }
        timer = setTimeout(
          () =>
            failUnlessReady(
              `${launch.command} did not list models within ${timeoutMs}ms`,
              'timeout'
            ),
          timeoutMs
        )
      }
      if (child.pid === undefined && child.ready) {
        void awaitProviderChildSpawn(child).then(armTimer)
      } else {
        armTimer()
      }
      child.stdout.on('data', (chunk: Buffer | string) => {
        output.write(chunk)
        if (output.truncated()) {
          failUnlessReady(
            `${launch.command} listed more than the model catalog reads`,
            'output-overflow'
          )
        } else {
          try {
            if (progressDecoder) {
              options.onOutput?.(
                progressDecoder.write(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk))
              )
            }
            if (options.completeOutput?.()) {
              resolveOnce(output.text())
            } else if (partialTimer === undefined && options.partialOutput?.ready(output.text())) {
              partialTimer = setTimeout(
                () => resolveOnce(output.text()),
                options.partialOutput.timeoutMs
              )
            }
          } catch (error) {
            rejectOnce(error)
          }
        }
      })
      child.stdout.on('error', () => {})
      child.stdin.on('error', () => {})
      child.on('error', (error) => {
        if (child.pid === undefined || providerLaunchFailed(error)) {
          spawnError ??= error
          fail(`${launch.command} could not start: ${error.message}`, 'spawn')
        } else if (isAbandonedWorkerChildError(error)) {
          fail(`${launch.command} listing lost its process worker: ${error.message}`, 'exit')
        }
      })
      // close follows stdout drainage; exit may arrive before the final bytes.
      child.on('close', (code: number | null) => {
        if (code === 0) {
          resolveOnce(output.text())
        } else {
          const detail = stderrDetail()
          fail(
            child.outcomeLost
              ? agentSessionFailureWords(agentSessionFailureFact('hostFault'), {
                  agentName: launch.command,
                  surface: 'rejection'
                }).reason
              : `${launch.command} exited ${code ?? 'by signal'}${detail ? `: ${detail}` : ''}`,
            'exit',
            child.outcomeLost
              ? undefined
              : { exitCode: code, stdout: output.text(), stderr: managed.stderrTail() }
          )
        }
      })
      try {
        child.stdin.end(launch.stdin ?? '')
      } catch {}
    })
    return { ok: true, output: text }
  } catch (error) {
    return { ok: false, error, spawnError }
  } finally {
    settled = true
    clearTimeout(timer)
    clearTimeout(partialTimer)
    unsubscribeShutdown()
    options.signal?.removeEventListener('abort', onAbort)
    await managed.close()
  }
}

function throwIfStopped(signal: AbortSignal | undefined, label: string): void {
  if (signal?.aborted) {
    throw new AgentModelCatalogProbeError(`${label} listing stopped`, 'stopped')
  }
}

export function isAgentModelCatalogWorkTimeout(signal?: AbortSignal): boolean {
  return (
    signal?.aborted === true &&
    signal.reason instanceof AgentModelCatalogProbeError &&
    signal.reason.reason === 'timeout'
  )
}

export type AgentModelCatalogReady<T> = (cleanup: () => Promise<unknown>, partial?: () => T) => void

export type AgentModelCatalogProbeConnection = {
  close(): Promise<unknown>
  readonly pid?: number | undefined
  readonly spawned?: Promise<void>
}

export async function runAgentModelCatalogSession<C extends AgentModelCatalogProbeConnection, T>(
  open: () => C,
  body: (connection: C, ready: AgentModelCatalogReady<T>) => Promise<T>,
  options: { label: string; timeoutMs?: number | null; signal?: AbortSignal }
): Promise<T> {
  const timeoutMs =
    options.timeoutMs === undefined ? AGENT_MODEL_CATALOG_PROBE_TIMEOUT_MS : options.timeoutMs
  throwIfStopped(options.signal, options.label)
  const connection = open()
  let timer: ReturnType<typeof setTimeout> | undefined
  let cleanup: (() => Promise<unknown>) | undefined
  let partial: (() => T) | undefined
  let settled = false
  const ready: AgentModelCatalogReady<T> = (closeSession, readPartial) => {
    if (!settled) {
      cleanup = closeSession
      partial = readPartial
    }
  }
  let onAbort = (): void => {}
  let unsubscribeShutdown = (): void => {}
  const deadline = new Promise<T>((resolve, reject) => {
    const expire = (): void => {
      settled = true
      if (partial) {
        resolve(partial())
      } else {
        reject(new AgentModelCatalogProbeError(`${options.label} listing timed out`, 'timeout'))
      }
    }
    onAbort = () => {
      if (isAgentModelCatalogWorkTimeout(options.signal)) {
        expire()
      } else {
        settled = true
        reject(new AgentModelCatalogProbeError(`${options.label} listing stopped`, 'stopped'))
      }
    }
    options.signal?.addEventListener('abort', onAbort, { once: true })
    unsubscribeShutdown = onHostShutdown(() => {
      settled = true
      reject(new AgentModelCatalogProbeError(`${options.label} listing stopped`, 'stopped'))
    })
    const armTimer = (): void => {
      if (settled || timeoutMs === null || timer !== undefined) {
        return
      }
      timer = setTimeout(expire, timeoutMs)
    }
    if (connection.pid === undefined && connection.spawned) {
      void connection.spawned.then(armTimer, armTimer)
    } else {
      armTimer()
    }
  })
  try {
    return await Promise.race([body(connection, ready), deadline])
  } finally {
    settled = true
    clearTimeout(timer)
    unsubscribeShutdown()
    options.signal?.removeEventListener('abort', onAbort)
    if (cleanup) {
      await withTimeout(cleanup(), 1_000, undefined)
    }
    await connection.close().catch(() => undefined)
  }
}
