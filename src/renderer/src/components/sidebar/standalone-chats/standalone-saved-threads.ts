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
  title: string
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
    at: Math.max(folder.lastActivityAt || 0, folder.updatedAt || 0, folder.createdAt || 0),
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

export function readUnifiedSavedThreads(): ReadonlyMap<string, SavedThread> {
  const state = useUnifiedThreads.getState()
  if (state.actions === null) {
    return EMPTY_SAVED_THREADS
  }
  return indexResumableSavedThreads(collectSavedThreadsFromUnifiedStore(state))
}

export function useStandaloneSavedThreads(): ReadonlyMap<string, SavedThread> {
  const profileId = useAppStoreKey('activeOrcaProfileId')
  const unifiedActive = useUnifiedThreads((state) => state.actions !== null)
  const [selectUnified] = useState(createUnifiedSavedThreadsSelector)
  const unifiedIndex = useUnifiedThreads(selectUnified)
  const [loadedHistory, setLoadedHistory] = useState<{
    profileId: string
    threads: ReadonlyMap<string, SavedThread>
  } | null>(null)

  useEffect(() => {
    if (unifiedActive || !profileId || typeof indexedDB === 'undefined') {
      return
    }
    let disposed = false
    void readHistory(profileId)
      .then((rows) => {
        if (!disposed) {
          setLoadedHistory({ profileId, threads: indexResumableSavedThreads(rows) })
        }
      })
      .catch(() => {
        if (!disposed) {
          setLoadedHistory({ profileId, threads: EMPTY_SAVED_THREADS })
        }
      })
    return () => {
      disposed = true
    }
  }, [profileId, unifiedActive])

  if (unifiedActive) {
    return unifiedIndex
  }
  return loadedHistory?.profileId === profileId ? loadedHistory.threads : EMPTY_SAVED_THREADS
}
