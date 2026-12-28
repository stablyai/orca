import type { OrchestrationDb } from '../orchestration-db'
import type { DispatchContextRow } from '../orchestration-records'

type HandedOver = Pick<DispatchContextRow, 'handed_over_by'>

/** The chats (/clear roots) in a Dispatch's `handed_over_by`. */
export function handedOverChats(stamp: string | null): string[] {
  const chats: unknown = stamp ? JSON.parse(stamp) : []
  return Array.isArray(chats) ? chats.filter((chat) => typeof chat === 'string') : []
}

/** A new Dispatch's `handed_over_by`: its own chats, else those of the Dispatch it retries or continues. */
export function handedOverStamp(
  chats: readonly string[] | undefined,
  earlier: readonly HandedOver[]
): string | null {
  return chats?.length
    ? JSON.stringify(chats)
    : (earlier.find((row) => row.handed_over_by)?.handed_over_by ?? null)
}

/** The chats that handed over a started worker's work look at their docks again. */
export function refreshHandedOverDocks(db: OrchestrationDb, dispatch: HandedOver): void {
  for (const chat of handedOverChats(dispatch.handed_over_by)) {
    db.workerDockSources?.invalidate(chat)
  }
}
