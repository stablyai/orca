import { DesktopUsageReadingSchema } from '#shared/backend/desktop-http-contract'
import { waitForPromiseWithSignal } from '#shared/concurrency/abort-signal-reason'
import {
  clearMiniMaxSessionCookieJar,
  MINIMAX_SESSION_PARTITION
} from '../rate-limits/providers/minimax/minimax-request-context'
import { OPENCODE_SESSION_PARTITION } from '../rate-limits/providers/opencode-go/opencode-go-request-session'

const maxBytes = 2 * 1024 * 1024
const busy = new Set<string>()
const miniMaxJars = new Set([MINIMAX_SESSION_PARTITION])

// Native setup can outlive a dead core. Allow one replacement and never reuse a busy jar.
async function withPartition<T>(
  base: string,
  parent: AbortSignal,
  timeout: number,
  run: (partition: string, signal: AbortSignal, setDeadline: (ms?: number) => void) => Promise<T>
): Promise<T> {
  parent.throwIfAborted()
  const partition = busy.has(base) ? `${base}-replacement` : base
  if (busy.has(partition)) {
    throw new Error('Usage session busy')
  }
  busy.add(partition)
  if (base === MINIMAX_SESSION_PARTITION) {
    miniMaxJars.add(partition)
  }
  const deadline = new AbortController()
  const signal = AbortSignal.any([parent, deadline.signal])
  let timer: ReturnType<typeof setTimeout> | undefined
  function setDeadline(ms?: number): void {
    clearTimeout(timer)
    if (ms && !signal.aborted) {
      timer = setTimeout(() => deadline.abort(), ms)
    }
  }
  setDeadline(timeout)
  const work = run(partition, signal, setDeadline).finally(() => busy.delete(partition))
  try {
    return await waitForPromiseWithSignal(work, signal)
  } finally {
    setDeadline()
  }
}

export async function readCookieLimits(params: unknown, signal: AbortSignal): Promise<unknown> {
  const parsed = DesktopUsageReadingSchema.safeParse(params)
  if (!parsed.success) {
    throw new Error('Invalid usage reading')
  }
  const reading = parsed.data
  signal.throwIfAborted()
  if (reading.provider === 'minimax-clear') {
    await Promise.all(
      [...miniMaxJars].map(async (partition) => {
        if (busy.has(partition)) {
          return
        }
        busy.add(partition)
        try {
          await waitForPromiseWithSignal(
            clearMiniMaxSessionCookieJar(partition).finally(() => busy.delete(partition)),
            AbortSignal.any([signal, AbortSignal.timeout(2_000)])
          )
        } catch {
          throw new Error('MiniMax session cleanup failed')
        }
      })
    )
    return
  }
  if (reading.provider === 'minimax') {
    const { fetchMiniMaxRateLimits } =
      await import('../rate-limits/providers/minimax/minimax-fetcher')
    return withPartition(MINIMAX_SESSION_PARTITION, signal, 17_000, (partition, signal) =>
      fetchMiniMaxRateLimits({ ...reading, partition, signal, maxBytes })
    )
  }
  if (reading.provider === 'opencode-go') {
    const { fetchOpenCodeGoRateLimits } =
      await import('../rate-limits/providers/opencode-go/opencode-go-usage-fetcher')
    return withPartition(
      OPENCODE_SESSION_PARTITION,
      signal,
      15_000,
      (partition, signal, setDeadline) =>
        fetchOpenCodeGoRateLimits(
          reading.cookie,
          reading.workspaceIdOverride,
          reading.proxy,
          signal,
          { partition, setDeadline, maxBytes }
        )
    )
  }
  const { fetchCursorSessionLimits } =
    await import('../rate-limits/providers/cursor/cursor-fetcher')
  const { source, token, proxy } = reading
  return fetchCursorSessionLimits(
    { source, token, maxBytes },
    { networkProxySettings: proxy, signal }
  ).catch(() => {
    throw new Error('Cursor usage request failed')
  })
}
