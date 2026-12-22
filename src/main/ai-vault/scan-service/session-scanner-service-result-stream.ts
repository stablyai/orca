import type { AiVaultSession } from '../../../shared/ai-vault/contracts/ai-vault-types'
import { createAiVaultScanCancelledError } from '../scan-lifecycle/ai-vault-scan-cancellation'
import { flushSessionParseCachePersist } from '../parse-cache/session-parse-cache-persistence'
import {
  AI_VAULT_SERVICE_SESSIONS_PAGE_SIZE,
  type AiVaultServiceChildMessage,
  type AiVaultServiceResultValue
} from './session-scanner-service-protocol'

// Shorter than the 20s periodic search pass so idle trimming fires reliably between passes.
const IDLE_MEMORY_TRIM_DELAY_MS = 15_000

export class SessionScannerIdleMemoryTrim {
  private timer: NodeJS.Timeout | null = null

  schedule(canTrim: () => boolean): void {
    if (this.timer) {
      return
    }
    this.timer = setTimeout(() => {
      this.timer = null
      if (canTrim()) {
        void flushSessionParseCachePersist({ canTrim })
      }
    }, IDLE_MEMORY_TRIM_DELAY_MS)
    this.timer.unref?.()
  }

  clear(): void {
    if (this.timer) {
      clearTimeout(this.timer)
      this.timer = null
    }
  }
}

// Waits for the channel to take each page, so the history is never queued whole on either side.
function sendAndDrain(message: AiVaultServiceChildMessage): Promise<void> {
  return new Promise((resolve, reject) => {
    if (!process.send) {
      resolve()
      return
    }
    process.send(message, (error: Error | null) => (error ? reject(error) : resolve()))
  })
}

export async function sendAiVaultServiceResult(
  id: number,
  value: AiVaultServiceResultValue,
  isCancelled: () => boolean,
  onPage?: (sessions: readonly AiVaultSession[]) => void
): Promise<void> {
  if (value.operation !== 'scan') {
    process.send?.({ type: 'result', id, ...value })
    return
  }
  const sendPage = async (sessions: AiVaultSession[]): Promise<void> => {
    // A cancel that lands while pages are going out stops them; the parent awaits only an answer.
    if (isCancelled()) {
      throw createAiVaultScanCancelledError()
    }
    onPage?.(sessions)
    await sendAndDrain({ type: 'sessions', id, sessions })
  }
  if (value.pages) {
    // Read one page from the index at a time, so the whole list never exists in this process.
    for await (const sessions of value.pages(AI_VAULT_SERVICE_SESSIONS_PAGE_SIZE)) {
      await sendPage(sessions)
    }
  } else {
    const { sessions } = value.value.result
    for (let start = 0; start < sessions.length; start += AI_VAULT_SERVICE_SESSIONS_PAGE_SIZE) {
      await sendPage(sessions.slice(start, start + AI_VAULT_SERVICE_SESSIONS_PAGE_SIZE))
    }
  }
  process.send?.({
    type: 'result',
    id,
    operation: 'scan',
    value: { ...value.value, result: { ...value.value.result, sessions: [] } }
  })
}

/** Holds startup parse-cache invalidations until after `ready` while flushing before any cache read. */
export class PendingInitInvalidationQueue {
  private paths: string[] = []

  enqueue(raw: unknown): boolean {
    if (!Array.isArray(raw)) {
      return false
    }
    this.paths = raw.filter((path): path is string => typeof path === 'string')
    return this.paths.length > 0
  }

  flush(invalidate: (path: string) => void): void {
    if (this.paths.length === 0) {
      return
    }
    const batch = this.paths
    this.paths = []
    for (const path of batch) {
      invalidate(path)
    }
  }

  scheduleFlush(invalidate: (path: string) => void, isStopped: () => boolean): void {
    if (this.paths.length > 0) {
      setImmediate(() => {
        if (!isStopped()) {
          this.flush(invalidate)
        }
      })
    }
  }
}
