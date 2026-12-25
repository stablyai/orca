import { useEffect, useMemo, useSyncExternalStore } from 'react'
import { runtimeHostConnectionStateForEntry } from '@/runtime/hosts/connections/runtime-host-connection-state'
import {
  appRuntimeStatusSubscriptions,
  readRuntimeStatuses
} from '@/store/slices/runtime-status/views/runtime-status-owner'
import type { AiVaultSession } from '../../../../../../shared/ai-vault/contracts/ai-vault-types'
import {
  ALL_EXECUTION_HOSTS_SCOPE,
  canonicalExecutionHostId,
  LOCAL_EXECUTION_HOST_ID,
  toRuntimeExecutionHostId,
  type ExecutionHostId,
  type ExecutionHostScope
} from '../../../../../../shared/execution-host/execution-host'
import { isConnectedRuntimeHostState } from '../../../../../../shared/remote-runtime/host-status/runtime-host-connection-state'
import type { RuntimeEnvironmentStatus } from '../../../../../../shared/remote-runtime/host-status/runtime-host-status'
import type { AiVaultHostScopeOption } from './ai-vault-host-scope'

export type AiVaultHostMenuPartition<T extends AiVaultHostScopeOption = AiVaultHostScopeOption> = {
  primaryOptions: readonly T[]
  otherOptions: readonly T[]
}

const EMPTY_HOST_SCOPE_OPTIONS: readonly never[] = []

function canonicalHostIdSet(ids: ReadonlySet<string>): Set<ExecutionHostId> {
  const canonical = new Set<ExecutionHostId>()
  for (const id of ids) {
    const normalized = canonicalExecutionHostId(id)
    if (normalized) {
      canonical.add(normalized)
    }
  }
  return canonical
}

/**
 * Split host scope options into top-level primary hosts and inactive hosts folded into
 * "Other configured hosts", preserving input order in both lists.
 */
export function partitionAiVaultHostScopeOptions<T extends AiVaultHostScopeOption>(
  options: readonly T[],
  args: {
    historyHostIds: ReadonlySet<string>
    activeHostId: string | null
    connectedHostIds: ReadonlySet<string>
    selected: ExecutionHostScope
  }
): AiVaultHostMenuPartition<T> {
  const activeHostId = canonicalExecutionHostId(args.activeHostId)
  const selectedHostId = canonicalExecutionHostId(args.selected)
  const historyHostIds = canonicalHostIdSet(args.historyHostIds)
  const connectedHostIds = canonicalHostIdSet(args.connectedHostIds)
  const primaryOptions: T[] = []
  const otherOptions: T[] = []

  for (const option of options) {
    const hostId = canonicalExecutionHostId(option.id)
    const keep =
      option.id === ALL_EXECUTION_HOSTS_SCOPE ||
      option.id === args.selected ||
      hostId === null ||
      hostId === LOCAL_EXECUTION_HOST_ID ||
      hostId === selectedHostId ||
      hostId === activeHostId ||
      historyHostIds.has(hostId) ||
      connectedHostIds.has(hostId)
    if (keep) {
      primaryOptions.push(option)
    } else {
      otherOptions.push(option)
    }
  }

  if (otherOptions.length === 0) {
    return { primaryOptions: options, otherOptions: EMPTY_HOST_SCOPE_OPTIONS }
  }
  return { primaryOptions, otherOptions }
}

/** Stable string key of connected runtime host IDs so status heartbeats avoid extra renders. */
export function connectedRuntimeHostKey(
  statuses: ReadonlyMap<string, RuntimeEnvironmentStatus> | undefined
): string {
  const connected: string[] = []
  for (const [environmentId, status] of statuses ?? []) {
    if (isConnectedRuntimeHostState(runtimeHostConnectionStateForEntry(status))) {
      connected.push(toRuntimeExecutionHostId(environmentId))
    }
  }
  return connected.sort().join('\n')
}

function createHostSetStore() {
  let snapshot: ReadonlySet<ExecutionHostId> = new Set()
  const listeners = new Set<() => void>()
  return {
    getSnapshot: () => snapshot,
    subscribe: (listener: () => void) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    set: (next: ReadonlySet<ExecutionHostId>) => {
      if (next === snapshot) {
        return
      }
      snapshot = next
      for (const listener of listeners) {
        listener()
      }
    }
  }
}

// Remember hosts that listed sessions across host-filter switches within this renderer session.
const hostsWithHistory = createHostSetStore()

function rememberHostsWithHistory(
  sessions: readonly Pick<AiVaultSession, 'executionHostId'>[]
): void {
  const known = hostsWithHistory.getSnapshot()
  let next: Set<ExecutionHostId> | null = null
  for (const session of sessions) {
    const hostId = canonicalExecutionHostId(session.executionHostId)
    if (!hostId || (next ?? known).has(hostId)) {
      continue
    }
    if (!next) {
      next = new Set(known)
    }
    next.add(hostId)
  }
  if (next) {
    hostsWithHistory.set(next)
  }
}

const subscribeRuntimeStatuses = (listener: () => void): (() => void) =>
  appRuntimeStatusSubscriptions().subscribeStatuses(listener)

function readConnectedRuntimeHostKey(): string {
  return connectedRuntimeHostKey(readRuntimeStatuses())
}

/** Partition the host menu by active workspace, live connection, selection, and session history. */
export function useAiVaultHostMenu<T extends AiVaultHostScopeOption>(
  {
    hostScopeOptions: options,
    executionHostScope: selected,
    activeExecutionHostScope: activeHostId
  }: {
    hostScopeOptions: readonly T[]
    executionHostScope: ExecutionHostScope
    activeExecutionHostScope: ExecutionHostId | null
  },
  history: readonly Pick<AiVaultSession, 'executionHostId'>[]
): AiVaultHostMenuPartition<T> {
  const connectedKey = useSyncExternalStore(
    subscribeRuntimeStatuses,
    readConnectedRuntimeHostKey,
    readConnectedRuntimeHostKey
  )
  const knownHistoryHosts = useSyncExternalStore(
    hostsWithHistory.subscribe,
    hostsWithHistory.getSnapshot,
    hostsWithHistory.getSnapshot
  )

  useEffect(() => {
    rememberHostsWithHistory(history)
  }, [history])

  return useMemo(() => {
    const historyHostIds = new Set(knownHistoryHosts)
    for (const session of history) {
      const hostId = canonicalExecutionHostId(session.executionHostId)
      if (hostId) {
        historyHostIds.add(hostId)
      }
    }
    const connectedHostIds = new Set(connectedKey ? connectedKey.split('\n') : [])
    return partitionAiVaultHostScopeOptions(options, {
      historyHostIds,
      activeHostId,
      connectedHostIds,
      selected
    })
  }, [activeHostId, connectedKey, history, knownHistoryHosts, options, selected])
}
