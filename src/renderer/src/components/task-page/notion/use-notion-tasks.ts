import { useCallback, useEffect, useRef, useState } from 'react'
import { notionGetTask, notionListTasks } from '@/runtime/notion/runtime-notion-client'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import type {
  NotionGetTaskResult,
  NotionListTasksResult,
  NotionTask
} from '../../../../../shared/notion/notion-tasks'

import type { NotionTaskStatusChoice } from '../../../../../shared/notion/notion-write-back'

const SEARCH_DEBOUNCE_MS = 300

export type NotionTaskListState = {
  loading: boolean
  loadingMore: boolean
  tasks: NotionTask[]
  dataSourceName: string
  nextCursor: string | null
  error: string | null
  unmapped: boolean
}

const EMPTY: NotionTaskListState = {
  loading: true,
  loadingMore: false,
  tasks: [],
  dataSourceName: '',
  nextCursor: null,
  error: null,
  unmapped: false
}

function failed(error: unknown): { ok: false; error: string } {
  return { ok: false, error: error instanceof Error ? error.message : 'Could not reach Notion.' }
}

export function useNotionTaskList(
  target: RuntimeClientTarget,
  repoId: string | null,
  query: string
): NotionTaskListState & { loadMore: () => void; reload: () => void } {
  const [state, setState] = useState(EMPTY)
  const [reloadCount, setReloadCount] = useState(0)
  const [search, setSearch] = useState(query)
  // Drops answers that arrive after a newer search or reload.
  const generation = useRef(0)

  useEffect(() => {
    const timer = setTimeout(() => setSearch(query), SEARCH_DEBOUNCE_MS)
    return () => clearTimeout(timer)
  }, [query])

  const fetchPage = useCallback(
    async (cursor: string | null) => {
      const current = cursor ? generation.current : ++generation.current
      setState((previous) =>
        cursor
          ? { ...previous, loadingMore: true, error: null }
          : { ...previous, loading: true, loadingMore: false, error: null }
      )
      const result: NotionListTasksResult = await notionListTasks(target, {
        repoId,
        ...(search ? { query: search } : {}),
        ...(cursor ? { cursor } : {})
      }).catch(failed)
      if (current !== generation.current) {
        return
      }
      setState((previous) => {
        if (!result.ok) {
          return {
            ...(cursor ? previous : EMPTY),
            loading: false,
            loadingMore: false,
            error: result.error,
            unmapped: result.unmapped === true
          }
        }
        return {
          ...EMPTY,
          loading: false,
          dataSourceName: result.dataSourceName,
          nextCursor: result.nextCursor,
          tasks: cursor ? [...previous.tasks, ...result.tasks] : result.tasks
        }
      })
    },
    [target, repoId, search]
  )

  useEffect(() => {
    void fetchPage(null)
  }, [fetchPage, reloadCount])

  return {
    ...state,
    loadMore: () => {
      if (state.nextCursor && !state.loadingMore) {
        void fetchPage(state.nextCursor)
      }
    },
    reload: () => setReloadCount((count) => count + 1)
  }
}

export function useNotionTaskDetail(
  target: RuntimeClientTarget,
  repoId: string | null,
  pageId: string | null
): {
  result: NotionGetTaskResult | null
  reload: () => void
  applyStatus: (status: NotionTaskStatusChoice) => void
} {
  const [result, setResult] = useState<NotionGetTaskResult | null>(null)
  const [reloadCount, setReloadCount] = useState(0)

  useEffect(() => {
    if (!pageId) {
      setResult(null)
      return
    }
    let stale = false
    setResult(null)
    void notionGetTask(target, { repoId, pageId })
      .catch(failed)
      .then((next) => {
        if (!stale) {
          setResult(next)
        }
      })
    return () => {
      stale = true
    }
  }, [target, repoId, pageId, reloadCount])

  return {
    result,
    reload: () => setReloadCount((count) => count + 1),
    applyStatus: (status) =>
      setResult((previous) =>
        previous?.ok && previous.task.id === pageId && previous.statusControl
          ? {
              ...previous,
              task: { ...previous.task, status: status.name, bucket: status.bucket },
              statusControl: { ...previous.statusControl, currentOptionId: status.id }
            }
          : previous
      )
  }
}
