// Tracks own-host waiting/blocked agent panes incrementally with a min-heap so updates stay O(1)/O(log W).
import { parseExecutionHostId } from '../../../shared/execution-host/execution-host'
import {
  AGENT_STATUS_STALE_AFTER_MS,
  agentStatusEvidenceObservedAt,
  isAgentStatusFresh
} from '../../../shared/agent-status/contracts/agent-status-freshness'
import type { AgentStatusIpcPayload } from '../../../shared/agent-status/contracts/agent-status-ipc-payload'
import { isHostListAgentPane } from '../terminal/records/pty-audience'

export type HostListRowPredicate = (row: AgentStatusIpcPayload) => boolean

const defaultIsHostListRow: HostListRowPredicate = (row) =>
  isHostListAgentPane(row.paneKey, row.worktreeId)

type TrackedWaitingPane = {
  /** Freshness expiry epoch ms, or null for structuredHost === 'owned' (never expires). */
  expiresAt: number | null
  fresh: boolean
  version: number
}

type ExpiryEntry = {
  paneKey: string
  expiresAt: number
  version: number
}

function isOwnHostConnection(connectionId: string | null): boolean {
  if (!connectionId) {
    return true
  }
  return parseExecutionHostId(connectionId)?.kind !== 'runtime'
}

export function latestOwnHostAgentRow(
  rows: readonly AgentStatusIpcPayload[],
  isHostList: HostListRowPredicate = defaultIsHostListRow
): AgentStatusIpcPayload | null {
  let latest: AgentStatusIpcPayload | null = null
  for (const row of rows) {
    if (
      row.providerSessionOnly === true ||
      !isOwnHostConnection(row.connectionId) ||
      !isHostList(row)
    ) {
      continue
    }
    if (!latest || row.receivedAt >= latest.receivedAt) {
      latest = row
    }
  }
  return latest
}

function classifyWaitingRow(
  row: AgentStatusIpcPayload,
  now: number,
  isHostList: HostListRowPredicate
): Omit<TrackedWaitingPane, 'version'> | null {
  if (
    row.providerSessionOnly === true ||
    !isOwnHostConnection(row.connectionId) ||
    !isHostList(row) ||
    (row.state !== 'waiting' && row.state !== 'blocked')
  ) {
    return null
  }
  const structuredHostOwned = row.structuredHost === 'owned' ? (true as const) : undefined
  const freshness = {
    updatedAt: row.receivedAt,
    evidenceObservedAt: row.evidenceObservedAt,
    restoredUnconfirmed: row.restoredUnconfirmed,
    structuredHostOwned
  }
  const fresh = isAgentStatusFresh(freshness, now, AGENT_STATUS_STALE_AFTER_MS)
  return {
    fresh,
    expiresAt: structuredHostOwned
      ? null
      : agentStatusEvidenceObservedAt(freshness) + AGENT_STATUS_STALE_AFTER_MS
  }
}

export class WaitingPanesTracker {
  private seeded = false
  private freshCount = 0
  private versionSeq = 0
  private readonly panes = new Map<string, TrackedWaitingPane>()
  private heap: ExpiryEntry[] = []

  isSeeded(): boolean {
    return this.seeded
  }

  hasPane(paneKey: string): boolean {
    return this.panes.has(paneKey)
  }

  isUnverifiedPane(paneKey: string): boolean {
    const entry = this.panes.get(paneKey)
    return entry !== undefined && !entry.fresh
  }

  reset(): void {
    this.seeded = false
    this.freshCount = 0
    this.panes.clear()
    this.heap = []
  }

  seed(
    rows: readonly AgentStatusIpcPayload[],
    now: number,
    isHostList: HostListRowPredicate = defaultIsHostListRow
  ): void {
    this.reset()
    const latestByPane = new Map<string, AgentStatusIpcPayload>()
    for (const row of rows) {
      if (
        row.providerSessionOnly === true ||
        !isOwnHostConnection(row.connectionId) ||
        !isHostList(row)
      ) {
        continue
      }
      const prev = latestByPane.get(row.paneKey)
      if (!prev || row.receivedAt >= prev.receivedAt) {
        latestByPane.set(row.paneKey, row)
      }
    }
    for (const row of latestByPane.values()) {
      const classified = classifyWaitingRow(row, now, isHostList)
      if (!classified) {
        continue
      }
      const version = ++this.versionSeq
      this.panes.set(row.paneKey, { ...classified, version })
      if (classified.fresh) {
        this.freshCount++
        if (classified.expiresAt !== null) {
          this.pushHeap({ paneKey: row.paneKey, expiresAt: classified.expiresAt, version })
        }
      }
    }
    this.seeded = true
  }

  /** Returns true when this pane's badge count or expiry schedule changed. */
  syncPane(
    paneKey: string,
    row: AgentStatusIpcPayload | null,
    now: number,
    isHostList: HostListRowPredicate = defaultIsHostListRow
  ): boolean {
    const prev = this.panes.get(paneKey) ?? null
    const next = row ? classifyWaitingRow(row, now, isHostList) : null
    if (!next) {
      if (!prev) {
        return false
      }
      this.panes.delete(paneKey)
      if (prev.fresh) {
        this.freshCount--
      }
      return prev.fresh
    }
    const version = ++this.versionSeq
    this.panes.set(paneKey, { ...next, version })
    if (prev?.fresh && !next.fresh) {
      this.freshCount--
    } else if (!prev?.fresh && next.fresh) {
      this.freshCount++
    }
    if (next.fresh && next.expiresAt !== null) {
      this.pushHeap({ paneKey, expiresAt: next.expiresAt, version })
      this.compactHeapIfBloated()
    }
    if (!prev) {
      return next.fresh
    }
    if (prev.fresh !== next.fresh) {
      return true
    }
    if (!next.fresh) {
      return false
    }
    if ((prev.expiresAt === null) !== (next.expiresAt === null)) {
      return true
    }
    return prev.expiresAt !== null && next.expiresAt !== null && next.expiresAt < prev.expiresAt
  }

  /** Pops only expired or superseded heap entries; O(1) when no pane has expired. */
  reconcile(
    now: number,
    readPane?: (paneKey: string) => AgentStatusIpcPayload | null | undefined,
    isHostList: HostListRowPredicate = defaultIsHostListRow
  ): { count: number; nextExpiryMs?: number } {
    while (this.heap.length > 0) {
      const top = this.heap[0]!
      const entry = this.panes.get(top.paneKey)
      if (!entry || !entry.fresh || entry.version !== top.version || entry.expiresAt === null) {
        this.popHeap()
        continue
      }
      if (now <= entry.expiresAt) {
        return { count: this.freshCount, nextExpiryMs: Math.max(1, entry.expiresAt - now) }
      }
      this.popHeap()
      // Confirm an expiring pane once against live storage in case freshness-only hooks renewed it.
      const latest = readPane?.(top.paneKey)
      if (latest !== undefined) {
        this.syncPane(top.paneKey, latest, now, isHostList)
        continue
      }
      entry.fresh = false
      entry.version = ++this.versionSeq
      this.freshCount--
    }
    return { count: this.freshCount }
  }

  private compactHeapIfBloated(): void {
    if (this.heap.length <= this.panes.size * 4 + 32) {
      return
    }
    const live: ExpiryEntry[] = []
    for (const [paneKey, entry] of this.panes) {
      if (entry.fresh && entry.expiresAt !== null) {
        live.push({ paneKey, expiresAt: entry.expiresAt, version: entry.version })
      }
    }
    this.heap = []
    for (const item of live) {
      this.pushHeap(item)
    }
  }

  private pushHeap(item: ExpiryEntry): void {
    const heap = this.heap
    heap.push(item)
    let index = heap.length - 1
    while (index > 0) {
      const parent = (index - 1) >> 1
      if (heap[parent]!.expiresAt <= heap[index]!.expiresAt) {
        break
      }
      ;[heap[parent], heap[index]] = [heap[index]!, heap[parent]!]
      index = parent
    }
  }

  private popHeap(): ExpiryEntry | undefined {
    const heap = this.heap
    if (heap.length === 0) {
      return undefined
    }
    const top = heap[0]
    const last = heap.pop()!
    if (heap.length > 0) {
      heap[0] = last
      let index = 0
      const length = heap.length
      while (true) {
        const left = index * 2 + 1
        const right = left + 1
        let smallest = index
        if (left < length && heap[left]!.expiresAt < heap[smallest]!.expiresAt) {
          smallest = left
        }
        if (right < length && heap[right]!.expiresAt < heap[smallest]!.expiresAt) {
          smallest = right
        }
        if (smallest === index) {
          break
        }
        ;[heap[index], heap[smallest]] = [heap[smallest]!, heap[index]!]
        index = smallest
      }
    }
    return top
  }
}
