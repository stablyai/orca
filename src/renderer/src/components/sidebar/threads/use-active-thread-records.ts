import { useMemo } from 'react'
import {
  describe,
  isLaunchRow,
  resumedRow,
  type SidebarThread,
  type SavedThread
} from './thread-record'
import { useResumingSessions } from './use-resuming-sessions'
import { readRecordChanges } from '@/store/record-transitions/keyed-record-change-reads'
import type { AppState } from '@/store/types'
import { useAppStoreKeyWhen } from '@/store/use-app-store-keys'
import { getWorktreeExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import type { AgentPaneThread } from '../../activity/threads/activity-thread-types'

const NO_PROVIDERS: (string | undefined)[] = []

function createReportedProviderSelector(threads: AgentPaneThread[]) {
  type Conversations = AppState['agentConversationsByPaneKey']
  const positions = new Map(threads.map((thread, index) => [thread.paneKey, index]))
  function provider(conversations: Conversations, thread: AgentPaneThread) {
    const identity = conversations[thread.paneKey]
    return identity?.worktreeId === thread.worktree.id &&
      identity.agent === thread.agentType &&
      identity.executionHostId ===
        getWorktreeExecutionHostId(thread.worktree, thread.repo ?? undefined)
      ? identity.providerSession?.id
      : undefined
  }
  let previous: Conversations | undefined
  let providers = NO_PROVIDERS
  return (conversations: Conversations) => {
    if (previous === conversations) {
      return providers
    }
    const changes = previous && readRecordChanges(conversations, previous)
    previous = conversations
    if (changes?.kind !== 'addressed') {
      const next = threads.map((thread) => provider(conversations, thread))
      if (next.length !== providers.length || next.some((value, i) => value !== providers[i])) {
        providers = next
      }
      return providers
    }
    let next = providers
    for (const key of changes.keys) {
      const i = positions.get(key)
      if (i === undefined) {
        continue
      }
      const value = provider(conversations, threads[i])
      if (providers[i] !== value) {
        if (next === providers) {
          next = providers.slice()
        }
        next[i] = value
      }
    }
    providers = next
    return providers
  }
}

function useReportedProviders(threads: AgentPaneThread[]) {
  const selectReported = useMemo(() => createReportedProviderSelector(threads), [threads])
  return useAppStoreKeyWhen(
    threads.length > 0,
    'agentConversationsByPaneKey',
    selectReported,
    NO_PROVIDERS
  )
}

function createThreadRecordCache(keepOpenThreads: boolean) {
  const cache = new WeakMap<
    SidebarThread,
    { reported: string | undefined; row: SavedThread | null }
  >()
  return (thread: SidebarThread, provider: string | undefined) => {
    const previous = cache.get(thread)
    if (previous && previous.reported === provider) {
      return previous.row
    }
    const saved = describe(thread, provider)
    const row = saved && keepOpenThreads ? { ...saved, protectedFromCompletion: true } : saved
    cache.set(thread, { reported: provider, row })
    return row
  }
}

type ActiveThread = {
  thread: SidebarThread
  row: SavedThread | null
  /** The row it becomes if the session it resumes is already listed. */
  resumed?: SavedThread
}

function createActiveThreadCache() {
  const cache = new WeakMap<SavedThread, { session: string; resumed: SavedThread }>()
  return (thread: SidebarThread, row: SavedThread | null, session?: string): ActiveThread => {
    if (!row || !session) {
      return { thread, row }
    }
    let entry = cache.get(row)
    if (entry?.session !== session) {
      entry = { session, resumed: resumedRow(row, thread.paneKey, session) }
      cache.set(row, entry)
    }
    return { thread, row, resumed: entry.resumed }
  }
}

export function useActiveThreadRecords(
  live: SidebarThread[],
  workers: AgentPaneThread[],
  keepOpenThreads: boolean
) {
  const reported = useReportedProviders(live)
  const workerProviders = useReportedProviders(workers)
  const recordFor = useMemo(() => createThreadRecordCache(keepOpenThreads), [keepOpenThreads])
  const sessions = useResumingSessions(live)
  const activeFor = useMemo(() => createActiveThreadCache(), [])
  const active = useMemo(
    () =>
      live.map((thread, index) =>
        activeFor(
          thread,
          recordFor(thread, reported[index]),
          sessions.size && isLaunchRow(thread) ? sessions.get(thread.tab.id) : undefined
        )
      ),
    [live, reported, sessions, recordFor, activeFor]
  )
  const excluded = useMemo(() => {
    const keys = new Set<string>()
    for (const [index, thread] of workers.entries()) {
      const row = recordFor(thread, workerProviders[index])
      if (row) {
        keys.add(row.key)
      }
    }
    return keys
  }, [workers, workerProviders, recordFor])

  return { active, excluded, workers }
}
