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
  isCancelled: () => boolean
): Promise<void> {
  if (value.operation !== 'scan') {
    process.send?.({ type: 'result', id, ...value })
    return
  }
  const { sessions } = value.value.result
  for (let start = 0; start < sessions.length; start += AI_VAULT_SERVICE_SESSIONS_PAGE_SIZE) {
    // A cancel that lands while pages are going out stops them; the parent awaits only an answer.
    if (isCancelled()) {
      throw createAiVaultScanCancelledError()
    }
    await sendAndDrain({
      type: 'sessions',
      id,
      sessions: sessions.slice(start, start + AI_VAULT_SERVICE_SESSIONS_PAGE_SIZE)
    })
  }
  process.send?.({
    type: 'result',
    id,
    operation: 'scan',
    value: { ...value.value, result: { ...value.value.result, sessions: [] } }
  })
}
