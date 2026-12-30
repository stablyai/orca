import type { BotItemsHost } from '../../../bots/items/bot-items-runtime'
import type { OrchestrationDb } from '../db/orchestration-db'
import {
  WORKER_DOCK_FAILURE_MS,
  type WorkerDockSnapshot
} from '#shared/orchestration/dock/worker-dock'
import { workerDockDelegationWake } from './worker-dock-delegation-wake'

// Items live on the bots DB worker. Only remember origins of recent failures the dock actually
// encountered. A changed item refreshes its sources even when the last failure was hidden.
type Host = Pick<BotItemsHost, 'existingStore'>
type Entry = { sources: Set<string>; until: number; closed: boolean; pending?: Promise<void> }
type Index = Map<string, Entry>
const byDb = new WeakMap<OrchestrationDb, Index>()
const byHost = new WeakMap<Host, OrchestrationDb>()
const prefix = 'bot-item:'

// Carry the host-only origin from the roster query without adding it to the wire snapshot.
type Identity = WorkerDockSnapshot['identities'][number]
const itemUids = new WeakMap<Identity, string>()
export function rememberWorkerItemOrigin(identity: Identity, origin: unknown): void {
  if (typeof origin === 'string' && origin.startsWith(prefix)) {
    itemUids.set(identity, origin.slice(prefix.length))
  }
}

export function closedWorkerItemOrigins(db: OrchestrationDb, source: string): string {
  const index = byDb.get(db)
  if (!index) {
    return '[]'
  }
  const origins: string[] = []
  const now = Date.now()
  for (const [uid, entry] of index) {
    if (entry.until <= now) {
      index.delete(uid)
    } else if (entry.closed && entry.sources.has(source)) {
      origins.push(prefix + uid)
    }
  }
  return JSON.stringify(origins)
}

function refresh(host: Host, db: OrchestrationDb, uid: string, entry: Entry): Promise<void> {
  const pending = host
    .existingStore(false)
    .then((store) => store?.getStatus(uid))
    .then((status) => {
      if (entry.pending !== pending || byDb.get(db)?.get(uid) !== entry) {
        return
      }
      const closed = status === 'done' || status === 'canceled'
      if (closed !== entry.closed) {
        entry.closed = closed
        workerDockDelegationWake(db).wakeSources(entry.sources)
      }
    })
    .catch((error) => {
      console.warn('[orchestration] could not read worker item status', error)
      const index = byDb.get(db)
      if (entry.pending === pending && index?.get(uid) === entry) {
        index.delete(uid)
        // Unknown status must not keep a failure hidden.
        if (entry.closed) {
          entry.closed = false
          workerDockDelegationWake(db).wakeSources(entry.sources)
        }
      }
    })
  entry.pending = pending
  return pending
}

export function refreshWorkerDockItems(host: Host, items: readonly { uid: string }[]): void {
  const db = byHost.get(host)
  if (!db) {
    return
  }
  for (const { uid } of items) {
    const entry = byDb.get(db)?.get(uid)
    if (entry && entry.until > Date.now()) {
      void refresh(host, db, uid, entry)
    }
  }
}

export async function resolveWorkerDockItems(
  host: Host,
  db: OrchestrationDb,
  source: string,
  snapshot: WorkerDockSnapshot
): Promise<boolean> {
  if (!snapshot.currentOnly) {
    return false
  }
  const entries = new Set<Entry>()
  for (const row of snapshot.identities) {
    if (row.state !== 'failed' || row.changedAt === null) {
      continue
    }
    const uid = itemUids.get(row)
    if (!uid) {
      continue
    }
    let index = byDb.get(db)
    if (!index) {
      index = new Map()
      byDb.set(db, index)
      byHost.set(host, db)
      db.onClose(() => {
        byDb.delete(db)
        if (byHost.get(host) === db) {
          byHost.delete(host)
        }
      })
    }
    let entry = index.get(uid)
    if (!entry) {
      entry = { sources: new Set(), closed: false, until: 0 }
      index.set(uid, entry)
      void refresh(host, db, uid, entry)
    }
    if (!entry.sources.has(source) && entry.closed) {
      workerDockDelegationWake(db).wakeSources([source])
    }
    entry.sources.add(source)
    entry.until = Math.max(entry.until, row.changedAt + WORKER_DOCK_FAILURE_MS)
    entries.add(entry)
  }
  // A close or reopen may have replaced the lookup while the bots DB worker was reading.
  await Promise.all(
    Array.from(entries, async (entry) => {
      let pending
      do {
        pending = entry.pending
        await pending
      } while (pending !== entry.pending)
    })
  )
  return Array.from(entries).some((entry) => entry.closed)
}
