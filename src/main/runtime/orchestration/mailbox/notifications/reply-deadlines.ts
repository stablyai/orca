// One wall-clock alarm per open orchestration database. Sleeping or quitting loses no thresholds.
import { onSystemResume } from '../../../../power/system-power-lifecycle'
import type { OrcaRuntimeService } from '../../../orca-runtime'
import type { OrchestrationDb } from '../../db/orchestration-db'
import { deliverReplyDeadline } from './reply-deadline-notice'

const MAX_TIMEOUT_MS = 2_147_483_647

export function startReplyDeadlines(runtime: OrcaRuntimeService, db: OrchestrationDb): () => void {
  let timer: ReturnType<typeof setTimeout> | undefined
  let armedAt = Infinity
  let reading = false

  function arm(at: number): void {
    if (reading || at >= armedAt || db.messages.onReplyDeadline !== arm) {
      return
    }
    clearTimeout(timer)
    armedAt = at
    timer = setTimeout(() => void wake(), Math.min(MAX_TIMEOUT_MS, Math.max(0, at - Date.now())))
    timer.unref?.()
  }

  function rearm(): void {
    const next = db.messages.nextReplyDeadline()
    if (next) {
      arm(next.next_at)
    }
  }

  async function wake(): Promise<void> {
    armedAt = Infinity
    reading = true
    try {
      const row = db.messages.nextReplyDeadline()
      if (row && row.next_at <= Date.now()) {
        await deliverReplyDeadline(runtime, db, row)
      }
      reading = false
      if (db.messages.onReplyDeadline === arm) {
        rearm()
      }
    } catch (error) {
      reading = false
      console.warn('[orchestration] reply deadline wake failed', error)
      arm(Date.now() + 5000)
    }
  }

  db.messages.onReplyDeadline = arm
  rearm()
  const stopResume = onSystemResume(() => {
    // A timer can have time left even when its wall-clock deadline passed during sleep.
    if (armedAt !== Infinity) {
      clearTimeout(timer)
      void wake()
    }
  })
  return () => {
    stopResume()
    db.messages.onReplyDeadline = undefined
    clearTimeout(timer)
  }
}
