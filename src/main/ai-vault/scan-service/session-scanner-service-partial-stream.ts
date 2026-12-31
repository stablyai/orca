import type { AiVaultSession } from '#shared/ai-vault/contracts/ai-vault-types'
import type { AiVaultScanWork } from '#shared/ai-vault/scanning/ai-vault-scan-progress'
import { aiVaultScanWork, trackAiVaultScanProgress } from '../scan-lifecycle/ai-vault-scan-progress'
import {
  copyAiVaultScanOptions,
  scanAiVaultSessionsPaged,
  type AiVaultPagedScan
} from '../session-scanner'
import type { AiVaultServiceScanOptions } from './session-scanner-service-protocol'

// Fast scans finish before the first flush, avoiding redundant IPC churn; long scans stream deltas.
const PARTIAL_SESSIONS_FAST_SCAN_MS = 150
const PARTIAL_SESSIONS_FIRST_COALESCE_MS = 40
const PARTIAL_SESSIONS_FLUSH_INTERVAL_MS = 250
const PARTIAL_SESSIONS_FIRST_BATCH_SIZE = 8
const PARTIAL_SESSIONS_BATCH_SIZE = 25
const PARTIAL_SESSIONS_MAX_EMITTED = 500

type Complete<T> = { [K in keyof Required<T>]: T[K] }

export async function runScanReportingProgress(args: {
  options: AiVaultServiceScanOptions
  signal: AbortSignal
  onProgress: (work: AiVaultScanWork) => void
  onPartialSessions: (sessions: AiVaultSession[]) => void
}): Promise<AiVaultPagedScan & { work: AiVaultScanWork | null }> {
  const stopProgress = trackAiVaultScanProgress(args.signal, args.onProgress)
  const partial = createPartialSessionStreamer({
    limit: args.options.limit,
    unlimited: args.options.unlimited,
    signal: args.signal,
    sendBatch: args.onPartialSessions
  })
  try {
    const scan = await scanAiVaultSessionsPaged(
      copyAiVaultScanOptions(args.options, args.signal, partial.onSessionFound)
    )
    const result: Complete<AiVaultPagedScan> & { work: AiVaultScanWork | null } = {
      result: scan.result,
      pages: scan.pages,
      unconfirmed: scan.unconfirmed,
      work: aiVaultScanWork(args.signal)
    }
    return result
  } finally {
    partial.dispose()
    stopProgress()
  }
}

export function createPartialSessionStreamer(args: {
  limit?: number
  unlimited?: boolean
  signal: AbortSignal
  sendBatch: (sessions: AiVaultSession[]) => void
}): {
  onSessionFound: (session: AiVaultSession) => void
  dispose: () => void
} {
  const maxEmitted =
    !args.unlimited &&
    typeof args.limit === 'number' &&
    Number.isInteger(args.limit) &&
    args.limit > 0
      ? Math.min(args.limit, PARTIAL_SESSIONS_MAX_EMITTED)
      : PARTIAL_SESSIONS_MAX_EMITTED
  const startedAt = performance.now()
  const emittedIds = new Set<string>()
  let pending: AiVaultSession[] = []
  let timer: ReturnType<typeof setTimeout> | null = null
  let flushedOnce = false
  let disposed = false

  const flush = (): void => {
    if (timer) {
      clearTimeout(timer)
      timer = null
    }
    if (disposed || args.signal.aborted || pending.length === 0) {
      pending = []
      return
    }
    const batch = pending
    pending = []
    flushedOnce = true
    args.sendBatch(batch)
  }

  return {
    onSessionFound(session) {
      if (
        disposed ||
        args.signal.aborted ||
        emittedIds.size >= maxEmitted ||
        emittedIds.has(session.id)
      ) {
        return
      }
      emittedIds.add(session.id)
      pending.push(session)
      const elapsed = performance.now() - startedAt
      const batchLimit = flushedOnce
        ? PARTIAL_SESSIONS_BATCH_SIZE
        : PARTIAL_SESSIONS_FIRST_BATCH_SIZE
      if (
        pending.length >= batchLimit &&
        (flushedOnce || elapsed >= PARTIAL_SESSIONS_FAST_SCAN_MS)
      ) {
        flush()
        return
      }
      if (!timer) {
        const delay = flushedOnce
          ? PARTIAL_SESSIONS_FLUSH_INTERVAL_MS
          : Math.max(PARTIAL_SESSIONS_FIRST_COALESCE_MS, PARTIAL_SESSIONS_FAST_SCAN_MS - elapsed)
        timer = setTimeout(flush, delay)
        timer.unref?.()
      }
    },
    dispose() {
      disposed = true
      if (timer) {
        clearTimeout(timer)
        timer = null
      }
      pending = []
    }
  }
}
