import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useSyncExternalStore
} from 'react'
import { runtimeHostConnectionStateForEntry } from '@/runtime/hosts/connections/runtime-host-connection-state'
import {
  appRuntimeStatusSubscriptions,
  readRuntimeStatuses
} from '@/store/slices/runtime-status/views/runtime-status-owner'
import {
  ALL_EXECUTION_HOSTS_SCOPE,
  canonicalExecutionHostId,
  LOCAL_EXECUTION_HOST_ID,
  toRuntimeExecutionHostId,
  type ExecutionHostId,
  type ExecutionHostScope
} from '#shared/execution-host/execution-host'
import { isConnectedRuntimeHostState } from '#shared/remote-runtime/host-status/runtime-host-connection-state'
import type { RuntimeEnvironmentStatus } from '#shared/remote-runtime/host-status/runtime-host-status'
import {
  hostHistoryStore,
  recordDeletedSessionForHostMenu,
  syncHostsWithHistory,
  type AiVaultHostHistoryScanSnapshot,
  type AiVaultHostMenuDeleteContext,
  type AiVaultHostMenuSessionRef
} from './ai-vault-host-history-memory'
import type { AiVaultHostScopeOption } from './ai-vault-host-scope'

export {
  forgetHostAfterSessionDelete,
  reconcileHostsWithHistory,
  type AiVaultAuthoritativeScan,
  type AiVaultHostHistoryScanSnapshot,
  type AiVaultHostMenuDeleteContext,
  type AiVaultHostMenuSessionRef
} from './ai-vault-host-history-memory'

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
  {
    sessions: history,
    hostWide,
    authoritativeScan,
    loadedSessionLimit
  }: AiVaultHostHistoryScanSnapshot
): AiVaultHostMenuPartition<T> & {
  captureDeleteContext: () => AiVaultHostMenuDeleteContext
  onSessionDeleted: (
    session: AiVaultHostMenuSessionRef,
    deleteContext: AiVaultHostMenuDeleteContext
  ) => void
} {
  const connectedKey = useSyncExternalStore(
    subscribeRuntimeStatuses,
    readConnectedRuntimeHostKey,
    readConnectedRuntimeHostKey
  )
  const hostHistory = useSyncExternalStore(
    hostHistoryStore.subscribe,
    hostHistoryStore.getSnapshot,
    hostHistoryStore.getSnapshot
  )

  const deleteContextRef = useRef<AiVaultHostMenuDeleteContext>({
    executionHostScope: selected,
    hostWide,
    authoritativeScan,
    loadedSessionLimit,
    observationSeq: 0
  })
  useLayoutEffect(() => {
    deleteContextRef.current = {
      executionHostScope: selected,
      hostWide,
      authoritativeScan,
      loadedSessionLimit,
      observationSeq: hostHistoryStore.getObservationSeq()
    }
  }, [authoritativeScan, hostWide, loadedSessionLimit, selected])

  useEffect(() => {
    const observationSeq = syncHostsWithHistory({
      sessions: history,
      executionHostScope: selected,
      hostWide,
      authoritativeScan,
      loadedSessionLimit
    })
    if (deleteContextRef.current.authoritativeScan === authoritativeScan) {
      deleteContextRef.current = {
        ...deleteContextRef.current,
        observationSeq
      }
    }
  }, [authoritativeScan, history, hostWide, loadedSessionLimit, selected])

  const captureDeleteContext = useCallback(
    (): AiVaultHostMenuDeleteContext => ({ ...deleteContextRef.current }),
    []
  )

  const onSessionDeleted = useCallback(
    (deletedSession: AiVaultHostMenuSessionRef, deleteContext: AiVaultHostMenuDeleteContext) => {
      recordDeletedSessionForHostMenu({
        deletedSession,
        ...deleteContext
      })
    },
    []
  )

  const partition = useMemo(() => {
    const historyHostIds = new Set(hostHistory.hosts)
    for (const session of history) {
      if (hostHistory.deletedSessionIds.has(session.id)) {
        continue
      }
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
  }, [activeHostId, connectedKey, history, hostHistory, options, selected])

  return useMemo(
    () => ({ ...partition, captureDeleteContext, onSessionDeleted }),
    [captureDeleteContext, onSessionDeleted, partition]
  )
}
