import { runProcess } from '@orca/process-host'
import { waitForPromiseWithSignal } from '../../../../shared/concurrency/abort-signal-reason'
import type { ProviderRateLimits } from '../../../../shared/agent-usage/rate-limits/rate-limit-types'
import type { GrokAuthSession } from './grok-auth'
import {
  markGrokUsageSubcommandUnsupported,
  resolveGrokBinary,
  runGrokSubprocess,
  type GrokCliCommandOptions
} from './grok-cli-binary'
import {
  grokRefusedPlanUsage,
  grokRejectedUsageCommand,
  parseGrokCliUsageStdout
} from './grok-usage-result'

export type { GrokCliCommandOptions } from './grok-cli-binary'

const GROK_USAGE_TIMEOUT_MS = 15_000

export type GrokCliUsageOutcome =
  | { kind: 'ok'; limits: ProviderRateLimits }
  | { kind: 'unsupported'; reason?: 'plan' }
  | { kind: 'error'; message: string }

type SharedRun<T> = { controller: AbortController; consumers: number; promise: Promise<T> }
type RunSlot<T> = { current: SharedRun<T> | null }

const usageRunSlot: RunSlot<GrokCliUsageOutcome> = { current: null }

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
        if (resolved.kind === 'missing' || !resolved.supportsUsage) {
          return { kind: 'unsupported' }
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
          if (grokRefusedPlanUsage(`${proc.stderr}\n${proc.stdout}`)) {
            return { kind: 'unsupported', reason: 'plan' }
          }
          if (grokRejectedUsageCommand(proc.stderr)) {
            markGrokUsageSubcommandUnsupported(resolved.program)
            return { kind: 'unsupported' }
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
