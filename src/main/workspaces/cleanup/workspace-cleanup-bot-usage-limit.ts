// Bounded, cancellable, non-promoting cold usage-limit wait hold for workspace cleanup.
// Runs ONLY for workspaces that have already passed all cheaper checks and would otherwise be removed.
import { lstat } from 'node:fs/promises'
import type { Repo } from '../../../shared/repository/repo-types'
import { LOCAL_EXECUTION_HOST_ID } from '../../../shared/execution-host/execution-host'
import type { RuntimeStore } from '../../runtime/construction/runtime-store-contract'
import { wslDistroForPath } from '../../wsl/filesystem/wsl-unc-access-gate'
import {
  resolveLocalProjectRuntimeForRepo,
  resolveLocalWorkspaceRuntime
} from '../execution-host/local-project-runtime-resolution'
import { isUsageLimitChatOpen } from '../../native-chat/agent-session-wire/recovery/structured-agent-session-usage-limit-disposition'
import { getStructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { structuredAgentSessionHostRefusal } from '../../runtime/agent-session/installation/structured-agent-session-host-refusal'
import {
  journalDatabasePath,
  journalDomainDatabasePath
} from '../../native-chat/agent-session-journal/database/journal-host-database'
import { getProfileUserDataPath } from '../../orca-profiles/profile-storage-paths'
import {
  createOpenWorkspaceChatIndex,
  type OpenChatIndexStore
} from './workspace-cleanup-open-chat-index'

/** Caps cold SQLite journal reads per cleanup pass; remaining candidates stay held until the next pass. */
export const MAX_CLEANUP_COLD_USAGE_LIMIT_READS = 16

export type BotUsageLimitHoldOutcome = 'none' | 'waiting' | 'unverified'

export type BotUsageLimitHoldHost = {
  deps: {
    store: OpenChatIndexStore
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

async function databaseHoldsChats(databasePath: string, signal?: AbortSignal): Promise<boolean> {
  try {
    // Not following a link: a missing target then fails the read below, which holds the workspace.
    await lstat(databasePath)
  } catch (error) {
    const code = error && typeof error === 'object' && 'code' in error ? error.code : undefined
    if (code === 'ENOENT' || code === 'ENOTDIR') {
      return false
    }
    throw error
  }
  const { getOrcaJournalSqliteClient } =
    await import('../../ai-vault/scanners/orca-journal/session-scanner-orca-journal-worker')
  return (await getOrcaJournalSqliteClient()).holdsChats(databasePath, signal)
}

/** False only when neither chat DB holds a chat; one that can't be read rejects, to fail closed. */
export async function checkPersistedChatsExist(
  stateDirectory: string,
  signal?: AbortSignal
): Promise<boolean> {
  return (
    (await databaseHoldsChats(journalDomainDatabasePath(stateDirectory), signal)) ||
    (await databaseHoldsChats(journalDatabasePath(stateDirectory), signal))
  )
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
  hasPersistedChats?: () => Promise<boolean>
}): BotUsageLimitHoldChecker {
  const maxColdReads = args.maxColdReads ?? MAX_CLEANUP_COLD_USAGE_LIMIT_READS
  const getHost = args.getHost ?? (() => getStructuredAgentSessionHost())
  const getHostRefusal = args.getHostRefusal ?? structuredAgentSessionHostRefusal
  const hasPersistedChats =
    args.hasPersistedChats ??
    (() => checkPersistedChatsExist(getProfileUserDataPath(), args.signal))
  let coldReads = 0
  let persistedChatsKnown: boolean | 'unreadable' | null = null
  const openChatIndex = createOpenWorkspaceChatIndex(args.signal)

  return {
    coldReadsUsed: () => coldReads,
    dispose: openChatIndex.dispose,
    checkWorkspace: async ({ worktreeId, path, repo }) => {
      if (args.signal?.aborted) {
        return 'unverified'
      }
      const host = getHost()
      if (!host) {
        if (getHostRefusal() !== null) {
          return 'unverified'
        }
        if (persistedChatsKnown === null) {
          try {
            persistedChatsKnown = await hasPersistedChats()
          } catch {
            persistedChatsKnown = 'unreadable'
          }
        }
        // The probe can take seconds: a chat host that started or was refused meanwhile overrides it.
        return persistedChatsKnown === false &&
          !args.signal?.aborted &&
          getHost() === null &&
          getHostRefusal() === null
          ? 'none'
          : 'unverified'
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
        // 2. Include any open/background chat in this worktree regardless of distro via store's incremental key index.
        if (openChatIndex.collectOpenSessionIds(recordStore, worktreeId, openSessionIds) !== 'ok') {
          return 'unverified'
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
