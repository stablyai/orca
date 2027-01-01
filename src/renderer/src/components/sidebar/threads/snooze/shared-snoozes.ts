import type { ThreadNotificationIdentity } from '#shared/notifications/thread-snooze'
import { isPairedWebClientWindow } from '@/app-shell/chrome/desktop-window-chrome'
import type { SavedThread } from '../thread-record'
import type { SnoozeCandidate } from './snooze-candidate'
import { notificationIdentity } from './notification-identity'
import { visitSnoozes, type SnoozeOrder } from './snooze-order'

export type SharedSnooze = ThreadNotificationIdentity &
  Pick<SavedThread, 'host' | 'workspace' | 'snoozeFromHost'> & {
    pane: string
    until: number
    revision: number
  }

const storageKey = (profile: string) => `orca.sharedThreadSnoozes.v1.${JSON.stringify(profile)}`

/** Only the main window loads thread history; its other windows read the snoozes from here. */
export function shareSnoozes(
  profile: string,
  open: readonly SnoozeCandidate[],
  closed: SnoozeOrder
): void {
  if (isPairedWebClientWindow()) {
    return
  }
  const rows: SharedSnooze[] = []
  const add = ({ record, until }: SnoozeCandidate): true => {
    rows.push({
      ...notificationIdentity(record),
      workerPrompts: record.snoozedWorkers?.filter((worker) => worker.prompts),
      host: record.host,
      workspace: record.workspace,
      snoozeFromHost: record.snoozeFromHost,
      pane: record.boundPane ?? record.pane,
      until,
      revision: record.snoozeChangedAt ?? until
    })
    return true
  }
  open.forEach(add)
  // A tab in another window has left this one, so its thread is closed here.
  visitSnoozes(closed, add)
  try {
    // First, so a failed write leaves other windows alerting rather than quiet for an ended snooze.
    window.localStorage.removeItem(storageKey(profile))
    if (rows.length) {
      window.localStorage.setItem(storageKey(profile), JSON.stringify(rows))
    }
  } catch {
    // Without storage, other windows alert as if nothing were snoozed.
  }
}

function readRows<T extends { pane: string; until: number }>(key: string, now: number): T[] {
  try {
    const rows: unknown = JSON.parse(window.localStorage.getItem(key) ?? '[]')
    return Array.isArray(rows)
      ? rows.filter((row) => typeof row?.pane === 'string' && row.until > now)
      : []
  } catch {
    return []
  }
}

type EndedSnooze = Pick<SharedSnooze, 'host' | 'pane' | 'until' | 'revision'>
const endedKey = (profile: string) => `orca.endedThreadSnoozes.v1.${JSON.stringify(profile)}`
const isSame = (a: EndedSnooze, b: EndedSnooze) =>
  a.pane === b.pane && a.host === b.host && a.revision === b.revision

export function readSharedSnoozes(profile: string, now: number): SharedSnooze[] {
  const rows = readRows<SharedSnooze>(storageKey(profile), now)
  const ended = rows.length ? readRows<EndedSnooze>(endedKey(profile), now) : []
  return ended.length ? rows.filter((row) => !ended.some((end) => isSame(end, row))) : rows
}

/** The main window may be closed or not see the question, and would keep sharing the snooze. */
export function endSharedSnooze(profile: string, snooze: SharedSnooze, now: number): void {
  const { host, pane, until, revision } = snooze
  try {
    const ended = [
      ...readRows<EndedSnooze>(endedKey(profile), now),
      { host, pane, until, revision }
    ]
    window.localStorage.setItem(endedKey(profile), JSON.stringify(ended))
  } catch {
    // Without storage nothing was shared either.
  }
}
