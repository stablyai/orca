import { useMemo } from 'react'
import { describe, type SidebarThread } from './thread-record'
import { useShallow } from '@/store/shallow'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { getWorktreeExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import type { AgentPaneThread } from '../../activity/threads/activity-thread-types'
import type { ActivityThreadSnapshot } from '../../activity/threads/activity-thread-projection'

export function useActiveThreadRecords(
  live: SidebarThread[],
  store: ActivityThreadSnapshot['storeData'],
  allThreads: AgentPaneThread[]
) {
  const workers = useMemo(
    () =>
      allThreads.filter(
        (thread) =>
          store.runtimeAgentOrchestrationByPaneKey[thread.paneKey] ||
          thread.paneEntry?.orchestration ||
          thread.currentAgentEntry?.orchestration ||
          thread.latestEvent?.entry.orchestration ||
          thread.events.some((event) => event.entry.orchestration)
      ),
    [allThreads, store.runtimeAgentOrchestrationByPaneKey]
  )
  const identityThreads = useMemo(() => [...live, ...workers], [live, workers])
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
  const automationRuns = useMemo(
    () =>
      new Set(
        Object.values(store.activityTabs).flatMap((tabs) =>
          tabs.flatMap((tab) => tab.automationRunPane ?? [])
        )
      ),
    [store.activityTabs]
  )
  const active = useMemo(
    () =>
      live.map((thread, index) => ({
        thread,
        row: describe(thread, reported[index], automationRuns)
      })),
    [live, reported, automationRuns]
  )
  const excluded = useMemo(() => {
    const keys = new Set<string>()
    for (const [index, thread] of workers.entries()) {
      const row = describe(thread, reported[live.length + index])
      if (row) {
        keys.add(row.key)
      }
    }
    return keys
  }, [workers, reported, live.length])

  return { active, excluded }
}
