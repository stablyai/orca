// Bounded, cancellable, non-promoting cold usage-limit wait hold for workspace cleanup.
// Runs ONLY for workspaces that have already passed all cheaper checks and would otherwise be removed.
import type { Repo } from '../../../shared/repository/repo-types'
import { LOCAL_EXECUTION_HOST_ID } from '../../../shared/execution-host/execution-host'
import type { RuntimeStore } from '../../runtime/construction/runtime-store-contract'
import { wslDistroForPath } from '../../wsl/filesystem/wsl-unc-access-gate'
import {
  resolveLocalProjectRuntimeForRepo,
  resolveLocalWorkspaceRuntime
} from '../execution-host/local-project-runtime-resolution'
import {
  isUsageLimitChatOpen,
  openUsageLimitChats
} from '../../native-chat/agent-session-wire/recovery/structured-agent-session-usage-limit-disposition'
import { getStructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import type { StructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-host'
import { structuredAgentSessionHostRefusal } from '../../runtime/agent-session/installation/structured-agent-session-host-refusal'
import { hasPersistedStructuredAgentSessionDatabaseFile } from '../../runtime/agent-session/records/persisted-agent-session-database-file'
import { getProfileUserDataPath } from '../../orca-profiles/profile-storage-paths'

/** Caps cold SQLite journal reads per cleanup pass; remaining candidates stay held until the next pass. */
export const MAX_CLEANUP_COLD_USAGE_LIMIT_READS = 16

export type BotUsageLimitHoldOutcome = 'none' | 'waiting' | 'unverified'

export type BotUsageLimitHoldHost = {
  deps: {
    store: Pick<
      StructuredAgentSessionHost['deps']['store'],
      | 'getRecord'
      | 'listVisibleSessionIds'
      | 'listBackgroundSessionIds'
      | 'isSessionTabVisible'
      | 'isSessionInBackground'
      | 'listWorkspaceSessions'
    > & {
      onRecordsChanged?: StructuredAgentSessionHost['deps']['store']['onRecordsChanged']
    }
  }
  usageLimitContinue?: {
    isSessionCachedOrLoaded?: (id: string) => boolean
    readCleanupUsageLimitWait: (
      id: string,
      options?: { signal?: AbortSignal }
    ) => Promise<'waiting' | 'none' | 'unavailable'>
  }
}

export type BotUsageLimitHoldChecker = {
  checkWorkspace: (args: {
    worktreeId: string
    path: string
    repo: Repo
  }) => Promise<BotUsageLimitHoldOutcome>
  coldReadsUsed: () => number
  dispose: () => void
}

/** Derives every WSL distro a chat in this checkout could have launched under (checkout path + project runtime). */
export function resolveCandidateChatWslDistros(
  store: RuntimeStore,
  repo: Repo,
  worktreePath: string
): (string | null)[] {
  const distros = new Set<string | null>([null])
  const pathDistro = wslDistroForPath(worktreePath)
  if (pathDistro) {
    distros.add(pathDistro)
  }
  const workspaceRuntime = resolveLocalWorkspaceRuntime(store, repo, worktreePath)
  if (workspaceRuntime?.status === 'resolved' && workspaceRuntime.runtime.kind === 'wsl') {
    distros.add(workspaceRuntime.runtime.distro)
  }
  const projectRuntime = resolveLocalProjectRuntimeForRepo(store, repo)
  if (projectRuntime?.status === 'resolved' && projectRuntime.runtime.kind === 'wsl') {
    distros.add(projectRuntime.runtime.distro)
  }
  return [...distros]
}

/**
 * Creates a per-run checker for active/scheduled usage-limit waits in a worktree's open chats.
 * Never installs or promotes the chat host, never promotes legacy journal conversions, and
 * bounds cold reads sequentially under `signal`.
 */
export function createBotUsageLimitHoldChecker(args: {
  store: RuntimeStore
  signal?: AbortSignal
  maxColdReads?: number
  getHost?: () => BotUsageLimitHoldHost | null
  getHostRefusal?: () => unknown
  hasPersistedChatDb?: () => Promise<boolean>
}): BotUsageLimitHoldChecker {
  const maxColdReads = args.maxColdReads ?? MAX_CLEANUP_COLD_USAGE_LIMIT_READS
  const getHost = args.getHost ?? (() => getStructuredAgentSessionHost())
  const getHostRefusal = args.getHostRefusal ?? structuredAgentSessionHostRefusal
  const hasPersistedChatDb =
    args.hasPersistedChatDb ??
    (() => hasPersistedStructuredAgentSessionDatabaseFile(getProfileUserDataPath()))
  let coldReads = 0
  let persistedChatDbKnown: boolean | 'unreadable' | null = null
  let openByWorkspace: Map<string, string[]> | null = null
  let subscribedStore: BotUsageLimitHoldHost['deps']['store'] | null = null
  let unsubscribeStore: (() => void) | null = null
  let disposed = false

  const clearSubscription = (): void => {
    unsubscribeStore?.()
    unsubscribeStore = null
    subscribedStore = null
    openByWorkspace = null
  }

  const dispose = (): void => {
    disposed = true
    args.signal?.removeEventListener('abort', dispose)
    clearSubscription()
  }

  if (args.signal) {
    if (args.signal.aborted) {
      disposed = true
    } else {
      args.signal.addEventListener('abort', dispose, { once: true })
    }
  }

  const ensureStoreSubscription = (
    recordStore: BotUsageLimitHoldHost['deps']['store']
  ): boolean => {
    if (recordStore === subscribedStore) {
      return unsubscribeStore !== null
    }
    clearSubscription()
    subscribedStore = recordStore
    if (!disposed && typeof recordStore.onRecordsChanged === 'function') {
      unsubscribeStore = recordStore.onRecordsChanged(() => {
        openByWorkspace = null
      })
      return true
    }
    return false
  }

  const readOpenWorkspaceSessionIds = (
    recordStore: BotUsageLimitHoldHost['deps']['store'],
    worktreeId: string
  ): readonly string[] => {
    if (ensureStoreSubscription(recordStore)) {
      if (!openByWorkspace) {
        const indexed = new Map<string, string[]>()
        for (const sessionId of openUsageLimitChats(recordStore)) {
          const record = recordStore.getRecord(sessionId)
          if (!record || record.location.executionHostId !== LOCAL_EXECUTION_HOST_ID) {
            continue
          }
          const list = indexed.get(record.location.workspaceId)
          if (list) {
            list.push(sessionId)
          } else {
            indexed.set(record.location.workspaceId, [sessionId])
          }
        }
        openByWorkspace = indexed
      }
      return openByWorkspace.get(worktreeId) ?? []
    }
    const matched: string[] = []
    for (const sessionId of openUsageLimitChats(recordStore)) {
      const record = recordStore.getRecord(sessionId)
      if (
        record &&
        record.location.executionHostId === LOCAL_EXECUTION_HOST_ID &&
        record.location.workspaceId === worktreeId
      ) {
        matched.push(sessionId)
      }
    }
    return matched
  }

  return {
    coldReadsUsed: () => coldReads,
    dispose,
    checkWorkspace: async ({ worktreeId, path, repo }) => {
      if (args.signal?.aborted) {
        return 'unverified'
      }
      const host = getHost()
      if (!host) {
        if (getHostRefusal() !== null) {
          return 'unverified'
        }
        if (persistedChatDbKnown === null) {
          try {
            persistedChatDbKnown = await hasPersistedChatDb()
          } catch {
            persistedChatDbKnown = 'unreadable'
          }
        }
        return persistedChatDbKnown === false ? 'none' : 'unverified'
      }
      const recordStore = host.deps.store
      const openSessionIds = new Set<string>()
      try {
        // 1. Check workspace sessions across host + path WSL + project-runtime WSL distros (catches unreadable records too).
        for (const wslDistro of resolveCandidateChatWslDistros(args.store, repo, path)) {
          const listed = recordStore.listWorkspaceSessions({
            executionHostId: LOCAL_EXECUTION_HOST_ID,
            workspaceKind: 'git-worktree',
            workspaceId: worktreeId,
            wslDistro
          })
          if (listed.hasUnreadable) {
            return 'unverified'
          }
          for (const sessionId of listed.sessionIds) {
            if (isUsageLimitChatOpen(recordStore, sessionId)) {
              openSessionIds.add(sessionId)
            }
          }
        }
        // 2. Include any open/background chat in this worktree regardless of distro via event-invalidated O(1) index.
        for (const sessionId of readOpenWorkspaceSessionIds(recordStore, worktreeId)) {
          openSessionIds.add(sessionId)
        }
      } catch {
        return 'unverified'
      }
      if (openSessionIds.size === 0) {
        return 'none'
      }
      const usageLimit = host.usageLimitContinue
      if (!usageLimit) {
        return 'unverified'
      }
      // Sequential, budgeted, signal-cancellable reads — never Promise.all over the fleet.
      for (const sessionId of openSessionIds) {
        if (args.signal?.aborted) {
          return 'unverified'
        }
        const loaded = usageLimit.isSessionCachedOrLoaded?.(sessionId) === true
        if (!loaded) {
          if (coldReads >= maxColdReads) {
            return 'unverified'
          }
          coldReads += 1
        }
        try {
          const outcome = await usageLimit.readCleanupUsageLimitWait(sessionId, {
            signal: args.signal
          })
          if (outcome === 'waiting') {
            return 'waiting'
          }
          if (outcome === 'unavailable') {
            return 'unverified'
          }
        } catch {
          return 'unverified'
        }
      }
      return 'none'
    }
  }
}
