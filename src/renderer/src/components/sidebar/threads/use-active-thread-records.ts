import { useMemo } from 'react'
import { describe, type SidebarThread } from './thread-record'
import { useShallow } from '@/store/shallow'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { getWorktreeExecutionHostId } from '../../../../../shared/execution-host/execution-host'

export function useActiveThreadRecords(live: SidebarThread[]) {
  const reported = useAppStoreKey(
    'agentConversationsByPaneKey',
    useShallow((conversations) =>
      live.map((thread) => {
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
  return useMemo(
    () => live.map((thread, index) => ({ thread, row: describe(thread, reported[index]) })),
    [live, reported]
  )
}
