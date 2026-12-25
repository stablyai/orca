import { createHash } from 'node:crypto'
import { runProcess } from '@orca/process-host'
import { waitForPromiseWithSignal } from '../../../../shared/concurrency/abort-signal-reason'
import { stripAnsiEscapeSequences } from '../../../../shared/terminal/protocol/escape/ansi-escape-sequences'
import type { ProviderRateLimits } from '../../../../shared/agent-usage/rate-limits/rate-limit-types'
import type { GrokAuthSession } from './grok-auth'
import {
  markGrokUsageSubcommandUnsupported,
  resetGrokBinaryCacheForTests,
  resolveGrokBinary,
  runGrokSubprocess,
  type GrokCliCommandOptions
} from './grok-cli-binary'
import { parseGrokCliUsageStdout } from './grok-usage-result'

export type { GrokCliCommandOptions } from './grok-cli-binary'

// Grok Build usage may return valid data after the shorter session-refresh deadline.
const GROK_USAGE_TIMEOUT_MS = 15_000
const GROK_SESSION_REFRESH_TIMEOUT_MS = 8_000
const REFRESH_COOLDOWN_MS = 5 * 60 * 1000
const MAX_REFRESH_COOLDOWN_ENTRIES = 16

export type GrokCliUsageOutcome =
  | { kind: 'ok'; limits: ProviderRateLimits }
  | { kind: 'unsupported'; reason: 'binary' | 'plan' }
  | { kind: 'error'; message: string }

type SharedRun<T> = { controller: AbortController; consumers: number; promise: Promise<T> }
type RunSlot<T> = { current: SharedRun<T> | null }

const usageRunSlot: RunSlot<GrokCliUsageOutcome> = { current: null }
const refreshRunSlot: RunSlot<boolean> = { current: null }
const refreshCooldownUntil = new Map<string, number>()

export function resetGrokCliUsageCachesForTests(): void {
  resetGrokBinaryCacheForTests()
  usageRunSlot.current = null
  refreshRunSlot.current = null
  refreshCooldownUntil.clear()
}

async function joinSharedRun<T>(
  slotRef: RunSlot<T>,
  callerSignal: AbortSignal | undefined,
  fallback: T,
  execute: (signal: AbortSignal) => Promise<T>
): Promise<T> {
  // Keep admission occupied until a draining run finishes terminating so rapid cancels cannot stack processes.
  while (slotRef.current?.controller.signal.aborted) {
    try {
      await waitForPromiseWithSignal(slotRef.current.promise, callerSignal)
    } catch {
      return fallback
    }
  }
  if (callerSignal?.aborted) {
    return fallback
  }
  let slot = slotRef.current
  if (!slot) {
    const controller = new AbortController()
    const created: SharedRun<T> = {
      controller,
      consumers: 0,
      promise: execute(controller.signal).catch(() => fallback)
    }
    slotRef.current = created
    const clear = (): void => {
      if (slotRef.current === created) {
        slotRef.current = null
      }
    }
    void created.promise.then(clear, clear)
    slot = created
  }
  slot.consumers += 1
  const current = slot
  let released = false
  const release = (abortIfEmpty: boolean): void => {
    if (released) {
      return
    }
    released = true
    current.consumers -= 1
    if (abortIfEmpty && current.consumers <= 0) {
      current.controller.abort()
    }
  }
  const onAbort = (): void => release(true)
  callerSignal?.addEventListener('abort', onAbort, { once: true })
  try {
    return await waitForPromiseWithSignal(current.promise, callerSignal)
  } catch {
    return fallback
  } finally {
    callerSignal?.removeEventListener('abort', onAbort)
    release(false)
  }
}

/** Read Grok Build 2.0 usage via capability-gated `grok usage --json` (#54210). */
export async function fetchGrokCliUsage(
  session: GrokAuthSession,
  options: GrokCliCommandOptions = {}
): Promise<GrokCliUsageOutcome> {
  return joinSharedRun(
    usageRunSlot,
    options.signal,
    { kind: 'error', message: 'Grok usage refresh was cancelled.' },
    async (signal): Promise<GrokCliUsageOutcome> => {
      try {
        const resolved = await resolveGrokBinary(options, signal)
        if (signal.aborted) {
          return { kind: 'error', message: 'Grok usage refresh was cancelled.' }
        }
        if (resolved.kind === 'probe-failed') {
          return { kind: 'error', message: 'Grok CLI capability check failed' }
        }
        if (resolved.kind === 'missing' || !resolved.capabilities.usage) {
          return { kind: 'unsupported', reason: 'binary' }
        }
        const proc = await runGrokSubprocess(
          options.runCommand ?? runProcess,
          { ...resolved, args: ['usage', '--json'], timeoutMs: GROK_USAGE_TIMEOUT_MS },
          signal
        )
        if (signal.aborted || proc.timedOut || proc.signal) {
          return { kind: 'error', message: 'Grok usage request timed out' }
        }
        if (proc.code !== 0) {
          if (
            /unknown (?:command|subcommand|flag)|unrecognized (?:command|subcommand|option|flag|argument)/i.test(
              proc.stderr
            )
          ) {
            markGrokUsageSubcommandUnsupported(resolved.program)
            return { kind: 'unsupported', reason: 'binary' }
          }
          // Plan eligibility depends on the signed-in account, not the CLI binary; do not poison the binary cache.
          if (
            /can['’]?t show your plan['’]?s usage here/i.test(
              stripAnsiEscapeSequences(`${proc.stderr}\n${proc.stdout}`)
            )
          ) {
            return { kind: 'unsupported', reason: 'plan' }
          }
          return { kind: 'error', message: 'Grok usage request failed' }
        }
        const limits = parseGrokCliUsageStdout(proc.stdout, session)
        return limits
          ? { kind: 'ok', limits }
          : { kind: 'error', message: 'Grok usage response could not be parsed' }
      } catch {
        return { kind: 'error', message: 'Grok usage request failed' }
      }
    }
  )
}

function recordRefreshCooldown(tokenHash: string, now: number): void {
  if (
    !refreshCooldownUntil.has(tokenHash) &&
    refreshCooldownUntil.size >= MAX_REFRESH_COOLDOWN_ENTRIES
  ) {
    for (const [k, until] of refreshCooldownUntil) {
      if (until <= now) {
        refreshCooldownUntil.delete(k)
      }
    }
    const oldest =
      refreshCooldownUntil.size >= MAX_REFRESH_COOLDOWN_ENTRIES
        ? refreshCooldownUntil.keys().next().value
        : undefined
    if (oldest !== undefined) {
      refreshCooldownUntil.delete(oldest)
    }
  }
  refreshCooldownUntil.set(tokenHash, now + REFRESH_COOLDOWN_MS)
}

/** Trigger a bounded, capability- and cooldown-gated CLI call to refresh expired xAI tokens (#36679). */
export async function refreshGrokCliSession(
  session: GrokAuthSession,
  options: GrokCliCommandOptions = {}
): Promise<boolean> {
  if (options.signal?.aborted) {
    return false
  }
  const tokenHash = createHash('sha256').update(session.accessToken).digest('hex')
  // Join an in-flight refresh BEFORE checking cooldown so concurrent callers wait for the active refresh.
  if (!refreshRunSlot.current && (refreshCooldownUntil.get(tokenHash) ?? 0) > Date.now()) {
    return false
  }
  return joinSharedRun(refreshRunSlot, options.signal, false, async (signal) => {
    try {
      if ((refreshCooldownUntil.get(tokenHash) ?? 0) > Date.now()) {
        return false
      }
      const resolved = await resolveGrokBinary(options, signal)
      if (signal.aborted || resolved.kind !== 'ok') {
        return false
      }
      // `grok models` makes an authenticated request that rotates auth.json; `sessions list` is a legacy fallback.
      const args = resolved.capabilities.models
        ? ['models']
        : resolved.capabilities.sessions
          ? ['sessions', 'list']
          : null
      if (!args) {
        return false
      }
      const proc = await runGrokSubprocess(
        options.runCommand ?? runProcess,
        { ...resolved, args, timeoutMs: GROK_SESSION_REFRESH_TIMEOUT_MS },
        signal
      )
      if (!signal.aborted) {
        recordRefreshCooldown(tokenHash, Date.now())
      }
      return !signal.aborted && !proc.timedOut && !proc.signal
    } catch {
      return false
    }
  })
}
