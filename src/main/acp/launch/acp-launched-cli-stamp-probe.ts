import { homedir } from 'node:os'
import { isAbsolute, resolve } from 'node:path'
import {
  abortSignalReason,
  throwIfSignalAborted
} from '../../../shared/concurrency/abort-signal-reason'
import type { agentExecutableStamp } from '../../native-chat/agent-model-catalog/agent-model-catalog-input-stamp'
import type { StructuredAgentSessionLogger } from '../../native-chat/agent-session-wire/host/structured-agent-session-logger'
import { resolveProviderChildEnv } from '../../provider-process/provider-process-launch'
import { inheritWindowsDiscoveryPath } from '../../pty/environment/windows-app-path'
import { acpSearchPath } from './acp-launch-command'
import type { AcpStructuredLaunch } from './acp-launch-invocation'

export type AcpLaunchFreshnessInput = Pick<
  AcpStructuredLaunch,
  'spec' | 'command' | 'prefixArgs' | 'cwd' | 'env' | 'envToDelete'
>

export type AcpFreshnessTarget = {
  readonly command: string
  readonly prefixArgs: readonly string[]
  readonly cwd: string
  readonly env: NodeJS.ProcessEnv
  readonly scopeKey: string
}

export type StampReadOutcome =
  | { kind: 'stamp'; value: string }
  | { kind: 'missing' }
  | { kind: 'timeout' }

const resolveAcpCommandPath = (command: string, cwd: string): string =>
  command && /[\\/]/.test(command) ? resolve(cwd, command) : command

function acpFreshnessScopeKey(command: string, prefixArgs: readonly string[], cwd: string): string {
  const normalized = resolveAcpCommandPath(command, cwd)
  return JSON.stringify([
    process.platform === 'win32' ? normalized.toLowerCase() : normalized,
    prefixArgs
  ])
}

function acpFreshnessProbeEnv(
  launch: Pick<AcpLaunchFreshnessInput, 'spec' | 'env' | 'envToDelete'>
): NodeJS.ProcessEnv {
  const childEnv = resolveProviderChildEnv(launch, process.env)
  const homePath = childEnv.HOME ?? childEnv.USERPROFILE ?? homedir()
  const searchEnv = Object.fromEntries(
    Object.entries(childEnv).filter((entry): entry is [string, string] => entry[1] !== undefined)
  )
  inheritWindowsDiscoveryPath(launch.env, searchEnv)
  const searchPath = acpSearchPath(launch.spec, searchEnv, homePath)
  return searchPath ? { ...childEnv, PATH: searchPath } : childEnv
}

export function acpFreshnessTarget(launch: AcpLaunchFreshnessInput): AcpFreshnessTarget {
  const command = launch.command ?? ''
  const prefixArgs = launch.prefixArgs ? [...launch.prefixArgs] : []
  const env = acpFreshnessProbeEnv(launch)
  const scopeKey = acpFreshnessScopeKey(command, prefixArgs, launch.cwd)
  return { command, prefixArgs, cwd: launch.cwd, env, scopeKey }
}

export function acpStampCacheKey(target: AcpFreshnessTarget): string {
  const bare = !/[\\/]/.test(target.command)
  const cwdKey =
    bare || !isAbsolute(target.command) || target.prefixArgs.some((arg) => !isAbsolute(arg))
      ? target.cwd
      : ''
  const pathKey = bare ? (target.env.PATH ?? target.env.Path ?? '') : ''
  return JSON.stringify([target.scopeKey, cwdKey, pathKey])
}

async function waitRetryDelay(delayMs: number, signal?: AbortSignal): Promise<void> {
  throwIfSignalAborted(signal)
  if (delayMs <= 0) {
    return
  }
  let timer: ReturnType<typeof setTimeout> | undefined
  let onAbort: (() => void) | undefined
  try {
    await new Promise<void>((resolve, reject) => {
      if (signal) {
        onAbort = () => reject(abortSignalReason(signal))
        signal.addEventListener('abort', onAbort, { once: true })
        if (signal.aborted) {
          reject(abortSignalReason(signal))
          return
        }
      }
      timer = setTimeout(resolve, delayMs)
      timer.unref?.()
    })
  } finally {
    if (timer !== undefined) {
      clearTimeout(timer)
    }
    if (signal && onAbort) {
      signal.removeEventListener('abort', onAbort)
    }
  }
}

export async function readExecutableStampOnce(
  readExecutableStamp: typeof agentExecutableStamp,
  target: AcpFreshnessTarget,
  timeoutMs: number,
  signal?: AbortSignal
): Promise<StampReadOutcome> {
  throwIfSignalAborted(signal)
  if (timeoutMs <= 0) {
    return { kind: 'timeout' }
  }
  let rawRead: Promise<string | null>
  try {
    rawRead = Promise.resolve(readExecutableStamp(target)).catch(() => null)
  } catch {
    return { kind: 'missing' }
  }
  let timer: ReturnType<typeof setTimeout> | undefined
  let onAbort: (() => void) | undefined
  try {
    const outcome = rawRead.then<StampReadOutcome>((value) =>
      value === null ? { kind: 'missing' } : { kind: 'stamp', value }
    )
    const wait = new Promise<StampReadOutcome>((resolve, reject) => {
      if (signal) {
        onAbort = () => reject(abortSignalReason(signal))
        signal.addEventListener('abort', onAbort, { once: true })
        if (signal.aborted) {
          reject(abortSignalReason(signal))
          return
        }
      }
      timer = setTimeout(() => resolve({ kind: 'timeout' }), timeoutMs)
      timer.unref?.()
    })
    return await Promise.race([outcome, wait])
  } finally {
    if (timer !== undefined) {
      clearTimeout(timer)
    }
    if (signal && onAbort) {
      signal.removeEventListener('abort', onAbort)
    }
  }
}

export async function captureExecutableStampWithRetry(options: {
  agent: string
  target: AcpFreshnessTarget
  readExecutableStamp: typeof agentExecutableStamp
  now: () => number
  timeoutMs: number
  maxAttempts: number
  retryDelayMs: number
  logger?: StructuredAgentSessionLogger
  signal?: AbortSignal
}): Promise<string | null> {
  const { target, signal } = options
  const startedAt = options.now()
  const remainingMs = (): number =>
    Math.max(0, options.timeoutMs - Math.max(0, options.now() - startedAt))
  let initialStamp: string | null = null
  let failureReason: 'timeout' | 'read-failed' | null = null
  let attempts = 0
  for (let attempt = 1; attempt <= options.maxAttempts; attempt += 1) {
    throwIfSignalAborted(signal)
    const budgetMs = remainingMs()
    if (budgetMs <= 0) {
      failureReason = 'timeout'
      break
    }
    attempts = attempt
    const outcome = await readExecutableStampOnce(
      options.readExecutableStamp,
      target,
      budgetMs,
      signal
    )
    throwIfSignalAborted(signal)
    if (outcome.kind === 'stamp') {
      initialStamp = outcome.value
      failureReason = null
      break
    }
    if (outcome.kind === 'timeout') {
      failureReason = 'timeout'
      break
    }
    failureReason = 'read-failed'
    if (attempt < options.maxAttempts) {
      const leftMs = remainingMs()
      if (leftMs <= 0 || (options.retryDelayMs > 0 && leftMs <= options.retryDelayMs)) {
        failureReason = 'timeout'
        break
      }
      await waitRetryDelay(options.retryDelayMs, signal)
    }
  }
  throwIfSignalAborted(signal)
  if (initialStamp === null) {
    options.logger?.warn('Could not capture ACP CLI baseline stamp before spawn', {
      scope: 'acp-cli-freshness',
      agent: options.agent,
      command: target.command,
      reason: failureReason ?? 'read-failed',
      attempts
    })
  }
  return initialStamp
}
