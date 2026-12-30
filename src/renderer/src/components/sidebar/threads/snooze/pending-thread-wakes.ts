import {
  parseRoutableExecutionHostId,
  type ExecutionHostId
} from '#shared/execution-host/execution-host'

export type PendingWake = {
  host: ExecutionHostId
  pane: string
  until: number
  revision: number
  /** When the person or a new request woke it; missing from earlier versions. */
  chosenAt?: number
  pairing: number
  environment: string
}

const prefix = (profile: string) => `orca.pendingThreadWake.v1.${JSON.stringify(profile)}:`

/** Only unacknowledged remote wakes need a separate record. History already restores active snoozes. */
export function holdWake(profile: string, wake: PendingWake): (() => void) | undefined {
  const key = prefix(profile) + JSON.stringify([wake.host, wake.pane, wake.revision])
  try {
    const storage = window.localStorage
    storage.setItem(key, JSON.stringify(wake))
    return () => {
      try {
        storage.removeItem(key)
      } catch {
        // A repeated clear is idempotent.
      }
    }
  } catch {
    // Storage may be unavailable. The in-memory retry still follows reconnection.
    return undefined
  }
}

export function pendingWakes(profile: string): PendingWake[] {
  const wakes: PendingWake[] = []
  try {
    const storage = window.localStorage
    const start = prefix(profile)
    for (const key of Object.keys(storage)) {
      if (!key.startsWith(start)) {
        continue
      }
      try {
        const row: PendingWake = JSON.parse(storage.getItem(key) ?? 'null')
        if (
          row &&
          typeof row.host === 'string' &&
          parseRoutableExecutionHostId(row.host) &&
          typeof row.pane === 'string' &&
          typeof row.environment === 'string' &&
          Number.isSafeInteger(row.pairing) &&
          Number.isSafeInteger(row.revision) &&
          Number.isSafeInteger(row.until) &&
          row.until > Date.now()
        ) {
          wakes.push(row)
          continue
        }
      } catch {
        // Drop just this unreadable wake.
      }
      storage.removeItem(key)
    }
  } catch {
    // The browser may have denied storage access.
  }
  return wakes.sort((a, b) => a.revision - b.revision)
}
