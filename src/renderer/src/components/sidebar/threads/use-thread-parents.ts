import { useEffect, useMemo, useState } from 'react'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { ipcOrRuntimeTargetForHostId } from '@/runtime/rpc/targets/runtime-client-target'
import { getWorktreeExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import {
  THREAD_DELEGATIONS_MAX_IDS,
  type ThreadParents
} from '../../../../../shared/rpc-contract/threads/thread-delegations-params'
import type { SidebarThread } from './thread-record'
import { threadId } from './thread-tree'

const SETTLE_MS = 300

/** Which listed thread last handed work to each of these, as their hosts recorded it. */
export function useThreadParents(threads: readonly SidebarThread[]): ThreadParents {
  const [answers, setAnswers] = useState<Record<string, ThreadParents>>({})
  const { key, revision } = useMemo(() => {
    // This computer also records the work it handed to chats on paired ones.
    const ids: Record<string, string[]> = { '': [] }
    let newest = 0
    for (const thread of threads) {
      const host = getWorktreeExecutionHostId(thread.worktree, thread.repo ?? undefined)
      const target = ipcOrRuntimeTargetForHostId(host)
      const id = threadId(thread)
      ids[''].push(id)
      if (target?.kind === 'environment') {
        ids[target.environmentId] = [...(ids[target.environmentId] ?? []), id]
      }
      newest = Math.max(newest, thread.latestTimestamp)
    }
    return { key: JSON.stringify(ids), revision: newest }
  }, [threads])
  useEffect(() => {
    let disposed = false
    const read = () => {
      for (const [environmentId, ids] of Object.entries<string[]>(JSON.parse(key))) {
        if (ids.length === 0) {
          continue
        }
        void callRuntimeRpc<{ parents: ThreadParents }>(
          environmentId ? { kind: 'environment', environmentId } : { kind: 'local' },
          'threads.delegations',
          { ids: ids.slice(0, THREAD_DELEGATIONS_MAX_IDS) },
          { suppressFeatureInteraction: true }
        )
          .then(({ parents }) => {
            if (!disposed) {
              setAnswers((previous) =>
                JSON.stringify(previous[environmentId]) === JSON.stringify(parents)
                  ? previous
                  : { ...previous, [environmentId]: parents }
              )
            }
          })
          // An older host records no delegations; its threads stay in a flat list.
          .catch(() => undefined)
      }
    }
    const timer = setTimeout(read, SETTLE_MS)
    return () => {
      disposed = true
      clearTimeout(timer)
    }
  }, [key, revision])
  return useMemo(() => {
    const parents: ThreadParents = {}
    for (const answer of Object.values(answers)) {
      for (const [id, link] of Object.entries(answer)) {
        if (!parents[id] || parents[id].at < link.at) {
          parents[id] = link
        }
      }
    }
    return parents
  }, [answers])
}
