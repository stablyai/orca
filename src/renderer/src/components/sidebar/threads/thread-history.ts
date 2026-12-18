import { writerForProfile, restoreCompletion } from './thread-history-writer'
import { useEffect, useMemo, useState } from 'react'
import { isWebClientLocation } from '@/app-shell/platform/web-client-location'
import { useNow } from '@/lib/window-activity/use-now'
import {
  describe,
  closedThread,
  mergeThread,
  settleInactive,
  type SavedThread,
  type SidebarThread
} from './thread-record'
export type { SavedThread, SidebarThread } from './thread-record'
import { useShallow } from '@/store/shallow'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { getWorktreeExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import type { Worktree } from '../../../../../shared/worktree/types'
import type { AgentPaneThread } from '../../activity/threads/activity-thread-types'
import type { ActivityThreadSnapshot } from '../../activity/threads/activity-thread-projection'

export function useThreadHistory(
  live: AgentPaneThread[],
  store: ActivityThreadSnapshot['storeData'],
  isBot: (worktree: Worktree) => boolean,
  allThreads: AgentPaneThread[]
) {
  const now = useNow(60000)
  const profile = useAppStoreKey('activeOrcaProfileId')
  const persistent = !!profile && !isWebClientLocation() && typeof indexedDB !== 'undefined'
  const [history, setHistory] = useState<{
    profile: typeof profile
    rows: Map<string, SavedThread>
  }>(() => ({ profile, rows: new Map() }))
  const [loaded, setLoaded] = useState<{ profile: typeof profile; writable: boolean } | null>(null)

  const ready = !persistent || loaded?.profile === profile
  const writable = persistent && loaded?.profile === profile && loaded?.writable === true
  useEffect(() => {
    setLoaded(null)
    let disposed = false
    if (persistent) {
      void writerForProfile(profile)
        .load()
        .then((rows) => {
          if (disposed) {
            return
          }
          setHistory({ profile, rows })
          setLoaded({ profile, writable: true })
        })
        .catch((error) => {
          console.warn('Could not load thread history', error)
          if (!disposed) {
            setLoaded({ profile, writable: false })
          }
        })
    }
    return () => {
      disposed = true
    }
  }, [profile, persistent])
  const identityThreads = useMemo(() => [...live, ...allThreads], [live, allThreads])
  const reported = useAppStoreKey(
    'agentConversationsByPaneKey',
    useShallow((conversations) =>
      identityThreads.map((thread) => {
        const identity = conversations[thread.paneKey]
        return identity?.worktreeId === thread.worktree.id &&
          identity.agent === thread.agentType &&
          identity.executionHostId ===
            getWorktreeExecutionHostId(thread.worktree, thread.repo ?? undefined)
          ? identity.providerSession?.id
          : undefined
      })
    )
  )
  const active = useMemo(() => {
    const conversations = new Set<string>()
    const entries: { thread: AgentPaneThread; row: SavedThread | null }[] = []
    for (const [index, thread] of live.entries()) {
      const row = describe(thread, reported[index])
      if (row) {
        if (conversations.has(row.key)) {
          continue
        }
        conversations.add(row.key)
      }
      entries.push({ thread, row })
    }
    return entries
  }, [live, reported])
  const excluded = useMemo(() => {
    const keys = new Set<string>()
    for (const [index, thread] of allThreads.entries()) {
      if (
        store.runtimeAgentOrchestrationByPaneKey[thread.paneKey] ||
        thread.paneEntry?.orchestration ||
        thread.currentAgentEntry?.orchestration ||
        thread.latestEvent?.entry.orchestration ||
        thread.events.some((event) => event.entry.orchestration)
      ) {
        const row = describe(thread, reported[live.length + index])
        if (row) {
          keys.add(row.key)
        }
      }
    }
    return keys
  }, [allThreads, store.runtimeAgentOrchestrationByPaneKey, reported, live.length])

  const [saving, setSaving] = useState<ReadonlySet<string>>(() => new Set())
  const merged = useMemo(() => {
    const rows = history.profile === profile ? history.rows : new Map<string, SavedThread>()
    const updates: SavedThread[] = []
    const removed: string[] = []
    const visible = new Set<string>()
    const records = new Map<string, SavedThread>()
    const threads: SidebarThread[] = []
    const doneThreads: SidebarThread[] = []
    for (const { thread, row } of active) {
      if (!row) {
        threads.push(thread)
        continue
      }
      visible.add(row.key)
      const old = rows.get(row.key)
      const provisional = row.provider
        ? JSON.stringify([row.host, row.workspace, 'terminal', row.agent, row.pane])
        : row.key

      const prior = rows.get(provisional)
      if (provisional !== row.key && prior) {
        visible.add(provisional)
        // Let the pending completion commit or roll back before retiring its key.
        if (saving.has(provisional)) {
          if (prior.provider !== row.provider) {
            updates.push({ ...prior, provider: row.provider })
          }
          records.set(row.pane, prior)
          const list = prior.done ? doneThreads : threads
          list.push(thread)
          continue
        }
        removed.push(provisional)
      }
      const record = mergeThread(row, old, prior, now, !!thread.tab.customTitle)
      if (record !== old) {
        updates.push(record)
      }
      records.set(row.pane, record)
      const list = record.done ? doneThreads : threads
      list.push(
        record.at === thread.latestTimestamp && record.title === thread.paneTitle
          ? thread
          : { ...thread, latestTimestamp: record.at, paneTitle: record.title }
      )
    }
    for (const row of rows.values()) {
      if (visible.has(row.key)) {
        continue
      }
      // A pane can run another conversation later. Only erase a proven worker identity.
      if (excluded.has(row.key)) {
        removed.push(row.key)
        continue
      }
      if (store.runtimeAgentOrchestrationByPaneKey[row.pane]) {
        continue
      }
      const worktree = store.getKnownWorktreeById(row.workspace, row.host)
      if (
        !worktree ||
        worktree.isArchived ||
        worktree.botOwner ||
        worktree.orchestrationProvenance ||
        isBot(worktree)
      ) {
        continue
      }
      const canonical =
        row.provider && !saving.has(row.key)
          ? JSON.stringify([row.host, row.workspace, 'terminal', row.agent, row.provider])
          : row.key
      if (canonical !== row.key) {
        removed.push(row.key)
        if (rows.has(canonical) || visible.has(canonical)) {
          continue
        }
        visible.add(canonical)
      }
      const record = settleInactive(canonical === row.key ? row : { ...row, key: canonical }, now)
      if (record !== row) {
        updates.push(record)
      }
      const closed = closedThread(record, worktree, store)
      records.set(closed.paneKey, record)
      const list = record.done || record.archived ? doneThreads : threads
      list.push(closed)
    }
    return {
      records,
      doneThreads: doneThreads.sort((a, b) => b.latestTimestamp - a.latestTimestamp),
      updates,
      removed,
      threads: threads.sort((a, b) => b.latestTimestamp - a.latestTimestamp)
    }
  }, [history, profile, active, store, isBot, excluded, now, saving])
  useEffect(() => {
    if (writable) {
      void writerForProfile(profile)
        .flush()
        .catch((error) => console.warn('Could not retry thread history', error))
    }
  }, [profile, writable, now])
  useEffect(() => {
    const { updates, removed } = merged
    if (!ready || (!updates.length && !removed.length)) {
      return
    }
    setHistory((previous) => {
      const rows = new Map(previous.profile === profile ? previous.rows : [])
      for (const key of removed) {
        rows.delete(key)
      }
      for (const row of updates) {
        rows.set(row.key, row)
      }
      return { profile, rows }
    })
    if (writable) {
      void writerForProfile(profile)
        .write(updates, removed)
        .catch((error) => console.warn('Could not save thread history', error))
    }
  }, [merged, profile, writable, ready])
  async function setDone(paneKey: string, done: boolean) {
    const record = merged.records.get(paneKey)
    if (!ready || !record || saving.has(record.key) || (persistent && !writable)) {
      return
    }
    const row = { ...record, archived: undefined, done, reopenedAt: done ? undefined : Date.now() }
    setHistory((previous) => ({ ...previous, rows: new Map(previous.rows).set(row.key, row) }))
    if (writable) {
      setSaving((keys) => new Set(keys).add(row.key))
      await writerForProfile(profile)
        .choose(row, record)
        .catch((error) => {
          setHistory((previous) => {
            const latest = previous.rows.get(row.key)
            if (
              previous.profile !== profile ||
              !latest ||
              latest.done !== row.done ||
              latest.reopenedAt !== row.reopenedAt ||
              latest.turn !== row.turn
            ) {
              return previous
            }
            const restored = restoreCompletion(latest, record)
            return { profile, rows: new Map(previous.rows).set(record.key, restored) }
          })
          throw error
        })
        .finally(() => {
          setSaving((keys) => {
            const remaining = new Set(keys)
            remaining.delete(row.key)
            return remaining
          })
        })
    }
  }
  return {
    threads: merged.threads,
    doneThreads: merged.doneThreads,
    records: merged.records,
    ready,
    canSetDone: (key: string) => (!persistent || writable) && !saving.has(key),
    setDone
  }
}
