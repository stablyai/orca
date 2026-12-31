import type { OrchestrationDb } from '../../db/orchestration-db'

export type MailDatabaseOwner = () => OrchestrationDb | null

/** A delayed pass belongs to the database that scheduled it, even if the mailbox name is reused. */
export function scheduleMailRecheck(
  delayMs: number,
  recheck: () => void,
  forget: () => void,
  getDb?: MailDatabaseOwner
): (() => void) | undefined {
  const owner = getDb?.()
  if (owner === null || owner?.isClosed) {
    return undefined
  }
  const detach = owner?.onClose(forget)
  const timer = setTimeout(() => {
    detach?.()
    if (getDb?.() === owner) {
      recheck()
    } else {
      forget()
    }
  }, delayMs)
  timer.unref?.()
  return () => {
    clearTimeout(timer)
    detach?.()
  }
}
