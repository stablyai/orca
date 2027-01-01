import { useEffect, useState } from 'react'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import type { ClosedChatTabSnapshot } from '@/store/slices/tabs/recently-closed-chat-tabs'
import { chatPaneKey } from '#shared/agent-session/view/chat-pane-address'
import type { ExecutionHostId } from '#shared/execution-host/execution-host'
import type { FolderWorkspace } from '#shared/folder-workspaces/folder-workspace-types'
import { composeWorktreeHostIdentity } from '#shared/worktree/host-qualified-identity'
import { canReopenThread } from '../threads/can-reopen-thread'
import { settledThreadKey } from '../threads/thread-keys'
import { readHistory, type SavedThread } from '../threads/thread-record'
import { useUnifiedThreads, type UnifiedThreads } from '../threads/unified/unified-threads-store'

const EMPTY_SAVED_THREADS: ReadonlyMap<string, SavedThread> = new Map()

let cachedProfileHistory: {
  readonly profileId: string
  readonly threads: ReadonlyMap<string, SavedThread>
} | null = null

let inFlightProfileLoad: {
  readonly profileId: string
  readonly promise: Promise<ReadonlyMap<string, SavedThread>>
} | null = null

function savedThreadRecency(row: SavedThread): number {
  return Math.max(row.turn ?? 0, row.sentAt ?? 0, row.at || 0)
}

function sameSavedThreadMap(
  previous: ReadonlyMap<string, SavedThread>,
  next: ReadonlyMap<string, SavedThread>
): boolean {
  if (previous.size !== next.size) {
    return false
  }
  for (const [key, value] of next) {
    const prior = previous.get(key)
    if (
      !prior ||
      prior.key !== value.key ||
      prior.host !== value.host ||
      prior.workspace !== value.workspace ||
      prior.chat !== value.chat ||
      prior.provider !== value.provider ||
      prior.agent !== value.agent ||
      prior.at !== value.at
    ) {
      return false
    }
  }
  return true
}

/** Keeps the newest resumable SavedThread per host-qualified workspace identity. */
export function indexResumableSavedThreads(
  threads: Iterable<SavedThread>
): ReadonlyMap<string, SavedThread> {
  const indexed = new Map<string, SavedThread>()
  for (const row of threads) {
    if (row.deleted || !canReopenThread(row)) {
      continue
    }
    const identity = composeWorktreeHostIdentity(row.host, row.workspace)
    const existing = indexed.get(identity)
    if (!existing) {
      indexed.set(identity, row)
      continue
    }
    const nextRecency = savedThreadRecency(row)
    const existingRecency = savedThreadRecency(existing)
    if (
      nextRecency > existingRecency ||
      (nextRecency === existingRecency && row.key > existing.key)
    ) {
      indexed.set(identity, row)
    }
  }
  return indexed
}

function collectSavedThreadsFromUnifiedStore(
  state: Pick<UnifiedThreads, 'closed' | 'archived' | 'records'>
): SavedThread[] {
  const rows: SavedThread[] = []
  for (const thread of state.closed) {
    if (thread.saved) {
      rows.push(thread.saved)
    }
  }
  for (const thread of state.archived) {
    if (thread.saved) {
      rows.push(thread.saved)
    }
  }
  const closedRecords = state.records.closedRecords
  if (closedRecords) {
    for (const thread of closedRecords.base.values()) {
      const base = thread.saved
      if (base) {
        rows.push(closedRecords.choices.get(base.key) ?? base)
      }
    }
  }
  return rows
}

export function savedThreadFromClosedChatSnapshot(
  snapshot: ClosedChatTabSnapshot,
  folder: FolderWorkspace,
  hostId: ExecutionHostId,
  workspaceKey: string,
  title: string,
  closedAt = 0
): SavedThread {
  const agent = snapshot.agent ?? folder.createdWithAgent ?? 'claude'
  const pane = chatPaneKey(snapshot.sessionId)
  return {
    key: settledThreadKey({
      host: hostId,
      workspace: workspaceKey,
      agent,
      chat: snapshot.sessionId,
      provider: null,
      pane
    }),
    host: hostId,
    workspace: workspaceKey,
    agent,
    title,
    at: closedAt,
    chat: snapshot.sessionId,
    provider: null,
    pane
  }
}

function createUnifiedSavedThreadsSelector(): (
  state: UnifiedThreads
) => ReadonlyMap<string, SavedThread> {
  let previous: ReadonlyMap<string, SavedThread> = EMPTY_SAVED_THREADS
  return (state) => {
    if (state.actions === null) {
      return EMPTY_SAVED_THREADS
    }
    const next = indexResumableSavedThreads(collectSavedThreadsFromUnifiedStore(state))
    if (sameSavedThreadMap(previous, next)) {
      return previous
    }
    previous = next
    return next
  }
}

function readUnifiedSavedThreads(): ReadonlyMap<string, SavedThread> {
  const state = useUnifiedThreads.getState()
  if (state.actions === null) {
    return EMPTY_SAVED_THREADS
  }
  return indexResumableSavedThreads(collectSavedThreadsFromUnifiedStore(state))
}

/** Loads and caches Classic-mode saved thread history scoped to one profile so unmounted shortcuts retain it. */
export async function loadStandaloneProfileSavedThreads(
  profileId: string,
  reader: (profile: string) => Promise<SavedThread[]> = readHistory
): Promise<ReadonlyMap<string, SavedThread>> {
  if (reader === readHistory && inFlightProfileLoad?.profileId === profileId) {
    return inFlightProfileLoad.promise
  }
  const promise = reader(profileId)
    .then((rows) => {
      const next = indexResumableSavedThreads(rows)
      const stable =
        cachedProfileHistory?.profileId === profileId &&
        sameSavedThreadMap(cachedProfileHistory.threads, next)
          ? cachedProfileHistory.threads
          : next
      cachedProfileHistory = { profileId, threads: stable }
      return stable
    })
    .catch(() => {
      if (cachedProfileHistory?.profileId === profileId) {
        return cachedProfileHistory.threads
      }
      cachedProfileHistory = { profileId, threads: EMPTY_SAVED_THREADS }
      return EMPTY_SAVED_THREADS
    })
  if (reader === readHistory) {
    const entry = { profileId, promise }
    inFlightProfileLoad = entry
    void promise.finally(() => {
      if (inFlightProfileLoad === entry) {
        inFlightProfileLoad = null
      }
    })
  }
  return promise
}

/** Reads resumable saved threads for either Unified mode or the cached Classic profile history. */
export function readStandaloneSavedThreadsForProfile(
  profileId: string | null
): ReadonlyMap<string, SavedThread> {
  if (useUnifiedThreads.getState().actions !== null) {
    return readUnifiedSavedThreads()
  }
  if (!profileId || cachedProfileHistory?.profileId !== profileId) {
    return EMPTY_SAVED_THREADS
  }
  return cachedProfileHistory.threads
}

export function useStandaloneSavedThreads(): ReadonlyMap<string, SavedThread> {
  const profileId = useAppStoreKey('activeOrcaProfileId')
  const unifiedActive = useUnifiedThreads((state) => state.actions !== null)
  const [selectUnified] = useState(createUnifiedSavedThreadsSelector)
  const unifiedIndex = useUnifiedThreads(selectUnified)
  const [loadedHistory, setLoadedHistory] = useState<{
    profileId: string
    threads: ReadonlyMap<string, SavedThread>
  } | null>(() =>
    profileId && cachedProfileHistory?.profileId === profileId ? cachedProfileHistory : null
  )

  useEffect(() => {
    if (unifiedActive || !profileId || typeof indexedDB === 'undefined') {
      return
    }
    let disposed = false
    void loadStandaloneProfileSavedThreads(profileId).then((threads) => {
      if (!disposed) {
        setLoadedHistory({ profileId, threads })
      }
    })
    return () => {
      disposed = true
    }
  }, [profileId, unifiedActive])

  if (unifiedActive) {
    return unifiedIndex
  }
  if (loadedHistory?.profileId === profileId) {
    return loadedHistory.threads
  }
  return profileId && cachedProfileHistory?.profileId === profileId
    ? cachedProfileHistory.threads
    : EMPTY_SAVED_THREADS
}
