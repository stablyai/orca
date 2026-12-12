import type {
  AiVaultScanPartialSessionsUpdate,
  AiVaultScanProgress,
  AiVaultScanProgressUpdate,
  AiVaultScanWork
} from '../../../shared/ai-vault/scanning/ai-vault-scan-progress'
import type { AiVaultServiceScanListener } from '../scan-service/session-scanner-service-request-deadline'

type Listener = (update: AiVaultScanProgressUpdate) => void
type PartialSessionsListener = (update: AiVaultScanPartialSessionsUpdate) => void

export type LocalAiVaultScanProgressHandle = AiVaultServiceScanListener & {
  finish: (work: AiVaultScanWork | null) => void
  fail: () => void
}

const MAX_PROGRESS_ENTRIES = 8
// Rescans re-check every file even when cached, and live agents' transcripts grow between them.
// Below this much reading the scan is quick, so windows keep the last finished strip.
const SHOWN_AFTER_CONTENT_BYTES = 64 * 1024 * 1024
const latest = new Map<string, AiVaultScanProgress>()
// Failed replacements restore the last finished progress for their key.
const currentScans = new Map<
  string,
  { handle: LocalAiVaultScanProgressHandle; fallback: AiVaultScanProgress | null }
>()
const listeners = new Set<Listener>()
const partialSessionListeners = new Set<PartialSessionsListener>()

export function localAiVaultScanProgress(scanKey: string): AiVaultScanProgress | null {
  return latest.get(scanKey) ?? null
}

export function onLocalAiVaultScanProgress(listener: Listener): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

export function onLocalAiVaultScanPartialSessions(listener: PartialSessionsListener): () => void {
  partialSessionListeners.add(listener)
  return () => partialSessionListeners.delete(listener)
}

function publish(scanKey: string, next: AiVaultScanProgress | null): void {
  latest.delete(scanKey)
  if (next) {
    latest.set(scanKey, next)
  }
  while (latest.size > MAX_PROGRESS_ENTRIES) {
    const oldest = latest.keys().next().value
    if (oldest === undefined) {
      break
    }
    latest.delete(oldest)
    for (const listener of listeners) {
      listener({ scanKey: oldest, progress: null })
    }
  }
  for (const listener of listeners) {
    listener({ scanKey, progress: next })
  }
}

/** Replacement takes ownership immediately so refresh never leaves the key empty. */
export function startLocalAiVaultScanProgress(
  scanKey: string,
  scanId: string,
  now: () => number = Date.now
): LocalAiVaultScanProgressHandle {
  const previous = latest.get(scanKey)
  const fallback =
    previous?.stage === 'finished' ? previous : (currentScans.get(scanKey)?.fallback ?? null)
  let current: AiVaultScanProgress = {
    scanId,
    stage: 'finding',
    agents: [],
    read: { done: 0, total: 0 },
    contentBytesRead: 0,
    startedAt: now(),
    settledAt: null
  }
  const visible = (): boolean => current.contentBytesRead >= SHOWN_AFTER_CONTENT_BYTES
  let shown = latest.get(scanKey) ?? null
  const publishShown = (): void => {
    const next = visible() ? current : fallback
    if (next !== shown) {
      shown = next
      publish(scanKey, next)
    }
  }
  const handle: LocalAiVaultScanProgressHandle = {
    work: (work) => {
      if (currentScans.get(scanKey)?.handle === handle) {
        current = { ...current, ...work }
        publishShown()
      }
    },
    partialSessions: (sessions) => {
      if (sessions.length === 0 || currentScans.get(scanKey)?.handle !== handle) {
        return
      }
      for (const listener of partialSessionListeners) {
        listener({ scanKey, scanId, sessions })
      }
    },
    finish: (work) => {
      if (currentScans.get(scanKey)?.handle === handle) {
        currentScans.delete(scanKey)
        publish(scanKey, { ...current, ...work, stage: 'finished', settledAt: now() })
      }
    },
    fail: () => {
      if (currentScans.get(scanKey)?.handle === handle) {
        currentScans.delete(scanKey)
        // A scan that stayed quiet leaves no partial strip the user never saw.
        publish(scanKey, fallback ?? (visible() ? { ...current, settledAt: now() } : null))
      }
    }
  }
  currentScans.set(scanKey, { handle, fallback })
  publishShown()
  return handle
}

export async function requestLocalAiVaultScan<T extends { work: AiVaultScanWork | null }>(
  request: (listener: AiVaultServiceScanListener) => Promise<T>,
  options: {
    now?: () => number
    progress?: LocalAiVaultScanProgressHandle
    scanKey?: string
    scanId?: string
  } = {}
): Promise<T> {
  const progress =
    options.progress ??
    startLocalAiVaultScanProgress(options.scanKey ?? '', options.scanId ?? '', options.now)
  try {
    const value = await request(progress)
    progress.finish(value.work)
    return value
  } catch (error) {
    progress.fail()
    throw error
  }
}
