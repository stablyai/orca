import { useCallback, useSyncExternalStore } from 'react'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import type { RuntimeClientTarget } from '../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import type {
  PersistantManagementSummary,
  PersistantWorkBoardItem
} from '../../../../shared/orchestration/persistant-work-board'

export type WorkBoardSnapshot = {
  /** `null` until the first answer arrives. */
  items: PersistantWorkBoardItem[] | null
  summary: PersistantManagementSummary | null
  /** The host runs an Orca without the work board, or could not be reached. */
  unavailable: boolean
}

const POLL_MS = 5_000
const EMPTY: WorkBoardSnapshot = { items: null, summary: null, unavailable: false }

type Entry = {
  snapshot: WorkBoardSnapshot
  listeners: Set<() => void>
  timer: ReturnType<typeof setTimeout> | null
  inFlight: boolean
}

// One poller per host, shared by every view that shows the board.
const entries = new Map<string, Entry>()

function keyOf(target: RuntimeClientTarget): string {
  return target.kind === 'local' ? 'local' : `environment:${target.environmentId}`
}

function publish(entry: Entry, snapshot: WorkBoardSnapshot): void {
  if (JSON.stringify(entry.snapshot) === JSON.stringify(snapshot)) {
    return
  }
  entry.snapshot = snapshot
  for (const listener of entry.listeners) {
    listener()
  }
}

async function poll(target: RuntimeClientTarget, entry: Entry): Promise<void> {
  if (entry.inFlight) {
    return
  }
  entry.inFlight = true
  try {
    const result = await callRuntimeRpc<{
      items: PersistantWorkBoardItem[]
      summary: PersistantManagementSummary
    }>(
      target,
      'orchestration.persistant.workBoard',
      {},
      { background: true, skipCompatibilityCheck: true }
    )
    publish(entry, { items: result.items, summary: result.summary, unavailable: false })
  } catch {
    publish(entry, {
      items: entry.snapshot.items ?? [],
      summary: entry.snapshot.summary,
      unavailable: true
    })
  } finally {
    entry.inFlight = false
    if (entry.listeners.size > 0) {
      entry.timer = setTimeout(() => void poll(target, entry), POLL_MS)
    }
  }
}

/** Ask every open board for this host to re-read now, e.g. after a change made here. */
export function refreshWorkBoard(target: RuntimeClientTarget): void {
  const entry = entries.get(keyOf(target))
  if (entry && entry.listeners.size > 0) {
    if (entry.timer) {
      clearTimeout(entry.timer)
      entry.timer = null
    }
    void poll(target, entry)
  }
}

export function useWorkBoard(target: RuntimeClientTarget | null): WorkBoardSnapshot {
  const key = target ? keyOf(target) : null
  const subscribe = useCallback(
    (listener: () => void) => {
      if (!target || !key) {
        return () => undefined
      }
      let entry = entries.get(key)
      if (!entry) {
        entry = { snapshot: EMPTY, listeners: new Set(), timer: null, inFlight: false }
        entries.set(key, entry)
      }
      const current = entry
      current.listeners.add(listener)
      if (current.listeners.size === 1 && !current.timer && !current.inFlight) {
        void poll(target, current)
      }
      return () => {
        current.listeners.delete(listener)
        if (current.listeners.size === 0 && current.timer) {
          clearTimeout(current.timer)
          current.timer = null
        }
      }
    },
    // The target object is rebuilt per render; its key is what identifies the host.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [key]
  )
  return useSyncExternalStore(
    subscribe,
    () => (key ? (entries.get(key)?.snapshot ?? EMPTY) : EMPTY),
    () => EMPTY
  )
}
