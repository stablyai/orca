import { useCallback, useEffect, useEffectEvent, useRef, useState } from 'react'
import { installWindowVisibilityInterval } from '@/lib/window-activity/window-visibility-interval'
import {
  notionGetTask,
  notionListTasks,
  subscribeNotionConnectionChanged
} from '@/runtime/notion/runtime-notion-client'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import type {
  NotionGetTaskResult,
  NotionListTasksResult,
  NotionTask
} from '../../../../../shared/notion/notion-tasks'

import { refreshNotionTaskPages } from './refresh-notion-task-pages'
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
  /** When these tasks were last read; null before the first answer and after a failure. */
  syncedAt: string | null
}

const EMPTY: NotionTaskListState = {
  loading: true,
  loadingMore: false,
  tasks: [],
  dataSourceName: '',
  nextCursor: null,
  error: null,
  unmapped: false,
  syncedAt: null
}

const IDLE: NotionTaskListState = { ...EMPTY, loading: false }

function failed(error: unknown): { ok: false; error: string } {
  return { ok: false, error: error instanceof Error ? error.message : 'Could not reach Notion.' }
}

type NotionTaskListOptions = {
  organisationId?: string
  /** False reads nothing and returns an empty list. */
  enabled?: boolean
  /** Reads the shown tasks again this often, without a loading state. */
  refreshMs?: number
}

export function useNotionTaskList(
  target: RuntimeClientTarget,
  repoId: string | null,
  query: string,
  { organisationId, enabled = true, refreshMs }: NotionTaskListOptions = {}
): NotionTaskListState & { loadMore: () => void; reload: () => void } {
  const [held, setHeld] = useState({ target, organisationId, list: EMPTY })
  // Never shows one organisation's tasks under the next while its own are loading.
  const state = !enabled
    ? IDLE
    : held.target === target && held.organisationId === organisationId
      ? held.list
      : EMPTY
  const [reloadCount, setReloadCount] = useState(0)
  const [search, setSearch] = useState(query)
  useEffect(() => subscribeNotionConnectionChanged(() => setReloadCount((count) => count + 1)), [])
  // Drops answers that arrive after a newer search, reload or organisation.
  const generation = useRef(0)

  useEffect(() => {
    const timer = setTimeout(() => setSearch(query), SEARCH_DEBOUNCE_MS)
    return () => clearTimeout(timer)
  }, [query])

  const fetchPage = useCallback(
    async (cursor: string | null) => {
      const current = cursor ? generation.current : ++generation.current
      const setState = (next: (previous: NotionTaskListState) => NotionTaskListState): void =>
        setHeld((last) => ({
          target,
          organisationId,
          list: next(
            last.target === target && last.organisationId === organisationId ? last.list : EMPTY
          )
        }))
      setState((previous) =>
        cursor
          ? { ...previous, loadingMore: true, error: null }
          : { ...previous, loading: true, loadingMore: false, error: null }
      )
      const result: NotionListTasksResult = await notionListTasks(target, {
        repoId,
        organisationId,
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
          syncedAt: new Date().toISOString(),
          tasks: cursor ? [...previous.tasks, ...result.tasks] : result.tasks
        }
      })
    },
    [target, repoId, organisationId, search]
  )

  useEffect(() => {
    if (enabled) {
      void fetchPage(null)
    }
    return () => {
      generation.current += 1
    }
  }, [enabled, fetchPage, reloadCount])

  const refresh = useEffectEvent(async () => {
    if (state.loading || state.loadingMore) {
      return
    }
    const current = generation.current
    const shown = state.tasks.length
    const result = await refreshNotionTaskPages(
      (cursor) =>
        notionListTasks(target, {
          repoId,
          organisationId,
          ...(search ? { query: search } : {}),
          ...(cursor ? { cursor } : {})
        }).catch(failed),
      shown
    )
    if (current !== generation.current) {
      return
    }
    setHeld((last) =>
      last.target !== target ||
      last.organisationId !== organisationId ||
      last.list.loadingMore ||
      last.list.tasks.length !== shown
        ? last
        : {
            ...last,
            list: result
              ? {
                  ...EMPTY,
                  loading: false,
                  dataSourceName: result.dataSourceName,
                  nextCursor: result.nextCursor,
                  syncedAt: new Date().toISOString(),
                  tasks: result.tasks
                }
              : { ...last.list, syncedAt: null }
          }
    )
  })
  useEffect(() => {
    if (!enabled || !refreshMs) {
      return
    }
    return installWindowVisibilityInterval({
      run: () => void refresh(),
      intervalMs: refreshMs,
      slowWhileUnfocused: true
    })
  }, [enabled, refreshMs])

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
  pageId: string | null,
  organisationId?: string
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
    void notionGetTask(target, { organisationId, repoId, pageId })
      .catch(failed)
      .then((next) => {
        if (!stale) {
          setResult(next)
        }
      })
    return () => {
      stale = true
    }
  }, [target, organisationId, repoId, pageId, reloadCount])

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
