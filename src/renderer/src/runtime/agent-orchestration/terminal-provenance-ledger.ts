import type { AppState } from '@/store/types'
import { toRuntimeExecutionHostId } from '../../../../shared/execution-host/execution-host'
import {
  isRemoteRuntimePtyId,
  parseRemoteRuntimePtyId
} from '../../../../shared/remote-runtime/remote-runtime-pty-id'
import { aliasKey } from './orchestration-row-identities'

export const EMPTY: Record<string, never> = {}
const EMPTY_CONTRIBUTIONS: readonly HostContribution[] = []

export type TerminalInputs = Partial<Pick<AppState, 'unifiedTabsByWorktree' | 'ptyIdsByTabId'>> & {
  tabsByWorktree?: Record<string, readonly { id: string; ptyId?: string | null }[]>
}

export type NormalizedTerminalInputs = {
  unifiedTabs: NonNullable<TerminalInputs['unifiedTabsByWorktree']>
  terminalTabs: NonNullable<TerminalInputs['tabsByWorktree']>
  ptyIds: NonNullable<TerminalInputs['ptyIdsByTabId']>
}

export type HostContribution = {
  hostKey: string
  tabId: string
  host: string | null
}

export type MergedHostMap = {
  values: Map<string, string | null>
  singleCounts: Map<string, number>
  multiCounts: Map<string, Map<string | null, number>>
}

export type TerminalLedger = {
  inputs: NormalizedTerminalInputs
  hosts: MergedHostMap
  tabs: MergedHostMap
  ptys: Map<string, string | null>
  unifiedByBucket: Map<string, readonly HostContribution[]>
  tabsByBucket: Map<string, readonly HostContribution[]>
}

export type SavedEntry = { had: boolean; value: string | null | undefined }

export function createMergedHostMap(): MergedHostMap {
  return { values: new Map(), singleCounts: new Map(), multiCounts: new Map() }
}

export function addMergedHost(target: MergedHostMap, key: string, host: string | null): void {
  if (!target.values.has(key)) {
    target.values.set(key, host)
    target.singleCounts.set(key, 1)
    return
  }
  const multi = target.multiCounts.get(key)
  if (multi) {
    multi.set(host, (multi.get(host) ?? 0) + 1)
    return
  }
  const current = target.values.get(key) ?? null
  if (current === host) {
    target.singleCounts.set(key, (target.singleCounts.get(key) ?? 0) + 1)
    return
  }
  const counts = new Map<string | null, number>([
    [current, target.singleCounts.get(key) ?? 1],
    [host, 1]
  ])
  target.singleCounts.delete(key)
  target.multiCounts.set(key, counts)
  target.values.set(key, null)
}

function removeMergedHost(target: MergedHostMap, key: string, host: string | null): void {
  const multi = target.multiCounts.get(key)
  if (!multi) {
    const next = (target.singleCounts.get(key) ?? 0) - 1
    if (next <= 0) {
      target.singleCounts.delete(key)
      target.values.delete(key)
    } else {
      target.singleCounts.set(key, next)
    }
    return
  }
  const next = (multi.get(host) ?? 0) - 1
  if (next <= 0) {
    multi.delete(host)
  } else {
    multi.set(host, next)
  }
  if (multi.size === 0) {
    target.multiCounts.delete(key)
    target.values.delete(key)
    return
  }
  if (multi.size === 1) {
    const entry = multi.entries().next().value
    if (entry) {
      target.multiCounts.delete(key)
      target.singleCounts.set(key, entry[1])
      target.values.set(key, entry[0])
    }
  }
}

function ptyHost(id?: string | null): string | null | undefined {
  if (!id) {
    return undefined
  }
  const remote = parseRemoteRuntimePtyId(id)
  return remote?.environmentId
    ? toRuntimeExecutionHostId(remote.environmentId)
    : isRemoteRuntimePtyId(id)
      ? null
      : undefined
}

export function resolveTabPtyHost(
  ids: readonly string[] | undefined,
  onVisit?: () => void
): string | null | undefined {
  if (!ids || ids.length === 0) {
    return undefined
  }
  let merged: string | null | undefined
  for (const id of ids) {
    onVisit?.()
    const host = ptyHost(id)
    if (host !== undefined) {
      merged = merged === undefined ? host : merged !== host ? null : host
    }
  }
  return merged
}

export function extractUnifiedContributions(
  tabs:
    | readonly {
        contentType: string
        worktreeId: string
        entityId: string
        executionHostId?: string
      }[]
    | undefined,
  onVisit?: () => void
): readonly HostContribution[] {
  if (!tabs || tabs.length === 0) {
    return EMPTY_CONTRIBUTIONS
  }
  let out: HostContribution[] | null = null
  for (const tab of tabs) {
    onVisit?.()
    if (tab.contentType === 'terminal' && tab.executionHostId) {
      out ??= []
      out.push({
        hostKey: aliasKey(tab.worktreeId, tab.entityId),
        tabId: tab.entityId,
        host: tab.executionHostId
      })
    }
  }
  return out ?? EMPTY_CONTRIBUTIONS
}

export function extractTerminalTabContributions(
  worktree: string,
  tabs: readonly { id: string; ptyId?: string | null }[] | undefined,
  onVisit?: () => void
): readonly HostContribution[] {
  if (!tabs || tabs.length === 0) {
    return EMPTY_CONTRIBUTIONS
  }
  let out: HostContribution[] | null = null
  for (const tab of tabs) {
    onVisit?.()
    const host = ptyHost(tab.ptyId)
    if (host !== undefined) {
      out ??= []
      out.push({ hostKey: aliasKey(worktree, tab.id), tabId: tab.id, host })
    }
  }
  return out ?? EMPTY_CONTRIBUTIONS
}

function sameContributions(
  a: readonly HostContribution[],
  b: readonly HostContribution[]
): boolean {
  if (a === b) {
    return true
  }
  if (a.length !== b.length) {
    return false
  }
  for (let i = 0; i < a.length; i += 1) {
    if (a[i].hostKey !== b[i].hostKey || a[i].tabId !== b[i].tabId || a[i].host !== b[i].host) {
      return false
    }
  }
  return true
}

export function hostMapsEqual(
  a: ReadonlyMap<string, string | null>,
  b: ReadonlyMap<string, string | null>
): boolean {
  if (a.size !== b.size) {
    return false
  }
  for (const [key, value] of a) {
    if (!b.has(key) || b.get(key) !== value) {
      return false
    }
  }
  return true
}

function recordPreValues(
  saved: Map<string, SavedEntry>,
  map: ReadonlyMap<string, string | null>,
  key: string
): void {
  if (!saved.has(key)) {
    saved.set(key, { had: map.has(key), value: map.get(key) })
  }
}

export function anySavedValueMoved(
  saved: ReadonlyMap<string, SavedEntry>,
  map: ReadonlyMap<string, string | null>
): boolean {
  for (const [key, before] of saved) {
    if (map.has(key) !== before.had || map.get(key) !== before.value) {
      return true
    }
  }
  return false
}

export function applyBucketDelta(
  ledger: TerminalLedger,
  bucketMap: Map<string, readonly HostContribution[]>,
  keys: ReadonlySet<string>,
  extract: (key: string) => readonly HostContribution[],
  beforeHosts: Map<string, SavedEntry>,
  beforeTabs: Map<string, SavedEntry>
): void {
  for (const key of keys) {
    const prev = bucketMap.get(key) ?? EMPTY_CONTRIBUTIONS
    const next = extract(key)
    if (sameContributions(prev, next)) {
      continue
    }
    for (const entry of prev) {
      recordPreValues(beforeHosts, ledger.hosts.values, entry.hostKey)
      recordPreValues(beforeTabs, ledger.tabs.values, entry.tabId)
      removeMergedHost(ledger.hosts, entry.hostKey, entry.host)
      removeMergedHost(ledger.tabs, entry.tabId, entry.host)
    }
    for (const entry of next) {
      recordPreValues(beforeHosts, ledger.hosts.values, entry.hostKey)
      recordPreValues(beforeTabs, ledger.tabs.values, entry.tabId)
      addMergedHost(ledger.hosts, entry.hostKey, entry.host)
      addMergedHost(ledger.tabs, entry.tabId, entry.host)
    }
    if (next.length > 0) {
      bucketMap.set(key, next)
    } else {
      bucketMap.delete(key)
    }
  }
}
