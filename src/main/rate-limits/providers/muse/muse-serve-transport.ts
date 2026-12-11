import { StringDecoder } from 'node:string_decoder'
import type {
  ProviderRateLimits,
  UsageRateLimitFailureKind
} from '../../../../shared/agent-usage/rate-limits/rate-limit-types'
import { isRecord } from './muse-usage-response'

export type JsonRpcMessage = Record<string, unknown>

export type MuseProbeChild = {
  pid?: number
  stdin: {
    write(data: string): unknown
    end(): unknown
    on?(event: 'error', listener: (error: Error) => void): unknown
  }
  stdout: { on(event: 'data', listener: (chunk: Buffer) => void): unknown }
  on(event: 'error', listener: (error: Error) => void): unknown
  on(event: 'exit', listener: (code: number | null, signal: NodeJS.Signals | null) => void): unknown
  on(event: 'close', listener: (code: number | null) => void): unknown
  kill(signal?: NodeJS.Signals): unknown
}

const DEFAULT_SIGTERM_GRACE_MS = 2_000
const DEFAULT_SIGKILL_GRACE_MS = 2_000

export function museProbeFailure(
  status: 'unavailable' | 'error',
  failureKind: UsageRateLimitFailureKind,
  error: string,
  now: number
): ProviderRateLimits {
  return {
    provider: 'muse',
    session: null,
    weekly: null,
    updatedAt: now,
    error,
    status,
    usageMetadata: {
      source: 'cli',
      attemptedSources: ['cli'],
      probeMode: 'active-probe',
      failureKind
    }
  }
}

export function expectMuseResponseOk(message: JsonRpcMessage, step: string): JsonRpcMessage {
  if (message.error !== undefined) {
    const detail = isRecord(message.error) ? message.error.message : undefined
    throw new Error(`${step}: ${typeof detail === 'string' ? detail : 'failed'}`)
  }
  return message
}

export type MuseMspConnection = {
  readonly isSettled: boolean
  send: (message: Record<string, unknown>) => boolean
  request: (method: string, params: unknown) => Promise<JsonRpcMessage>
  wait: (ms: number) => Promise<void>
  finish: (value: ProviderRateLimits) => void
}

/**
 * Manages the JSON-RPC stdio lifecycle for one ephemeral `muse serve` child process.
 * Guards against post-settlement writes (`ERR_STREAM_WRITE_AFTER_END`), child stdin pipe errors,
 * and waits for child termination (`SIGTERM` -> `SIGKILL` fallback) before resolving.
 */
export function createMuseMspConnection(options: {
  child: MuseProbeChild
  signal?: AbortSignal
  timeoutMs: number
  sigtermGraceMs?: number
  sigkillGraceMs?: number
  now: () => number
  onNotification: (method: string, params: unknown) => void
  onSettled?: () => void
  onChildExitPending?: (exited: Promise<void>) => void
  resolve: (value: ProviderRateLimits) => void
}): MuseMspConnection {
  const { child, signal, timeoutMs, now, onNotification, onSettled, resolve } = options
  const sigtermGraceMs = options.sigtermGraceMs ?? DEFAULT_SIGTERM_GRACE_MS
  const sigkillGraceMs = options.sigkillGraceMs ?? DEFAULT_SIGKILL_GRACE_MS
  let settled = false
  let resolved = false
  let childExited = false
  let pendingResult: ProviderRateLimits | null = null
  let sigtermTimer: ReturnType<typeof setTimeout> | null = null
  let sigkillTimer: ReturnType<typeof setTimeout> | null = null
  let resolveExit: () => void = () => {}
  const exited = new Promise<void>((resolveChild) => {
    resolveExit = resolveChild
  })
  let buffer = ''
  const decoder = new StringDecoder('utf8')
  let nextId = 1
  const pending = new Map<
    number,
    { resolve: (message: JsonRpcMessage) => void; reject: (error: Error) => void }
  >()
  let activeWaitTimer: ReturnType<typeof setTimeout> | null = null
  let resolveActiveWait: (() => void) | null = null

  const clearShutdownTimers = (): void => {
    if (sigtermTimer !== null) {
      clearTimeout(sigtermTimer)
      sigtermTimer = null
    }
    if (sigkillTimer !== null) {
      clearTimeout(sigkillTimer)
      sigkillTimer = null
    }
  }

  const settleResolution = (): void => {
    if (resolved || pendingResult === null) {
      return
    }
    resolved = true
    clearShutdownTimers()
    resolve(pendingResult)
  }

  const markChildExited = (): void => {
    childExited = true
    resolveExit()
    if (settled) {
      settleResolution()
    }
  }

  const finish = (value: ProviderRateLimits): void => {
    if (settled) {
      return
    }
    settled = true
    pendingResult = value
    clearTimeout(timer)
    if (activeWaitTimer !== null) {
      clearTimeout(activeWaitTimer)
      activeWaitTimer = null
    }
    resolveActiveWait?.()
    resolveActiveWait = null
    signal?.removeEventListener('abort', onAbort)
    const stopError = new Error('Muse quota probe stopped.')
    for (const waiter of pending.values()) {
      waiter.reject(stopError)
    }
    pending.clear()
    onSettled?.()
    try {
      child.stdin.end()
    } catch {
      // stdin may already be closed
    }
    if (childExited) {
      settleResolution()
      return
    }
    try {
      child.kill('SIGTERM')
    } catch {
      // A failed signal does not prove the child has exited.
    }
    if (childExited) {
      settleResolution()
      return
    }
    // Wait for child exit (with SIGKILL fallback) so timed-out probes never outlive the account claim.
    sigtermTimer = setTimeout(() => {
      sigtermTimer = null
      if (childExited) {
        settleResolution()
        return
      }
      try {
        child.kill('SIGKILL')
      } catch {
        // Keep waiting for exit so the account claim cannot be released early.
      }
      if (childExited) {
        settleResolution()
      } else {
        sigkillTimer = setTimeout(() => {
          sigkillTimer = null
          if (childExited) {
            return
          }
          pendingResult = museProbeFailure(
            'error',
            'server',
            'Muse quota probe child did not exit after termination.',
            now()
          )
          options.onChildExitPending?.(exited)
          settleResolution()
        }, sigkillGraceMs)
      }
    }, sigtermGraceMs)
  }

  const onAbort = (): void =>
    finish(museProbeFailure('error', 'usage-unavailable', 'Muse quota probe was cancelled.', now()))
  const timer = setTimeout(
    () =>
      finish(
        museProbeFailure('error', 'server', 'Muse quota probe did not report usage in time.', now())
      ),
    timeoutMs
  )
  signal?.addEventListener('abort', onAbort, { once: true })

  // Handle stdin errors before the first write so pipe failures only fail this probe.
  child.stdin.on?.('error', (error) =>
    finish(
      museProbeFailure('error', 'server', `Muse quota probe stdin error: ${error.message}`, now())
    )
  )

  child.stdout.on('data', (chunk: Buffer) => {
    if (settled) {
      return
    }
    buffer += decoder.write(chunk)
    let newline = buffer.indexOf('\n')
    while (newline !== -1) {
      const line = buffer.slice(0, newline).trim()
      buffer = buffer.slice(newline + 1)
      newline = buffer.indexOf('\n')
      if (!line) {
        continue
      }
      let parsed: unknown
      try {
        parsed = JSON.parse(line)
      } catch {
        continue
      }
      if (!isRecord(parsed) || settled) {
        continue
      }
      if (typeof parsed.id === 'number' && pending.has(parsed.id)) {
        const waiter = pending.get(parsed.id)
        pending.delete(parsed.id)
        waiter?.resolve(parsed)
      } else if (typeof parsed.method === 'string') {
        onNotification(parsed.method, parsed.params)
      }
    }
  })

  child.on('error', (error) => {
    if (settled) {
      return
    }
    if (child.pid === undefined) {
      markChildExited()
    }
    finish(
      museProbeFailure(
        'unavailable',
        'cli-unavailable',
        `Could not start Muse: ${error.message}`,
        now()
      )
    )
  })
  child.on('exit', () => {
    markChildExited()
    finish(
      museProbeFailure('error', 'server', 'Muse exited before reporting refreshed usage.', now())
    )
  })
  child.on('close', () => {
    markChildExited()
    finish(
      museProbeFailure('error', 'server', 'Muse exited before reporting refreshed usage.', now())
    )
  })

  if (signal?.aborted) {
    onAbort()
  }

  const send = (message: Record<string, unknown>): boolean => {
    if (settled) {
      return false
    }
    child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', ...message })}\n`)
    return true
  }

  return {
    get isSettled() {
      return settled
    },
    send,
    request: (method: string, params: unknown) => {
      if (settled) {
        return Promise.reject(new Error('Muse quota probe stopped.'))
      }
      const id = nextId++
      return new Promise((resolveRequest, rejectRequest) => {
        pending.set(id, { resolve: resolveRequest, reject: rejectRequest })
        if (!send({ id, method, params })) {
          pending.delete(id)
          rejectRequest(new Error('Muse quota probe stopped.'))
        }
      })
    },
    wait: (ms: number) => {
      if (settled || ms <= 0) {
        return Promise.resolve()
      }
      return new Promise<void>((resolveWait) => {
        resolveActiveWait = resolveWait
        activeWaitTimer = setTimeout(() => {
          activeWaitTimer = null
          resolveActiveWait = null
          resolveWait()
        }, ms)
      })
    },
    finish
  }
}
