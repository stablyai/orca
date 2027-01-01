import { skipToken, useQuery, useQueryClient } from '@tanstack/react-query'
import { useCallback, useLayoutEffect, useRef, useState, type SetStateAction } from 'react'
import type { Unasked } from '../../layout/list-beside'
import { hostQueryKey } from '../../query/host-query-key'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import type { ConnectionState } from '../../transport/connection/connection-state'
import type { ActionableTaskItem, TaskItem } from '../mobile-tasks-project-workspace-types'
import type { DetailPayload } from '../mobile-tasks-provider-detail-types'
import { TASKS_TARGET } from '../screen-state/task-query-storage'
import { sameGitHubTask, taskItemIdentity, taskItemResultKey } from './github-task-identity'
import { withHostedItemState, type HostedItemState } from './mobile-tasks-item-mapping'
import { useTaskCommentDraft } from './task-draft-rows'

type ItemUpdate = SetStateAction<ActionableTaskItem | null>
type ShownItem = {
  actionItem: ActionableTaskItem | null
  /** The item whose details are read; details that fill in the open item do not read them again. */
  detailRequestItem: ActionableTaskItem | null
  /** Counts what was opened, the same item again too. */
  opens: number
}

const taskDetailKey = (hostId: string | undefined, item: ActionableTaskItem | null) =>
  hostQueryKey(hostId ?? '', 'tasks.itemDetail', TASKS_TARGET, {
    item: item && taskItemResultKey(item)
  })
// The item's page reads it, so a reconnect must not.
const DETAIL_META = { streamBacked: true }

/** An item's details as last read, so its page opens on them. */
export function useTaskDetail(
  hostId: string | undefined,
  item: ActionableTaskItem | null
): { detail: DetailPayload | null; readAt: number } {
  const { data, dataUpdatedAt } = useQuery<DetailPayload>({
    queryKey: taskDetailKey(hostId, item),
    queryFn: skipToken,
    meta: DETAIL_META
  })
  return { detail: data ?? null, readAt: dataUpdatedAt }
}

/** The one task open on the page: which item, its details and its comment draft. */
export function useOpenTaskItem(
  hostId: string | undefined,
  client: RpcClient | null,
  /** A list that draws its own copy of the item hears its new state. */
  onStateChanged: (item: ActionableTaskItem, state: HostedItemState) => void
) {
  const queryClient = useQueryClient()
  const [detailLoading, setLoading] = useState(false)
  const [detailRefreshing, setRefreshing] = useState(false)
  const [detailError, setDetailError] = useState('')
  const [detailRefreshSeq, setDetailRefreshSeq] = useState(0)
  // Set only by the user's explicit Refresh and consumed by the load it starts; other reloads read ordinarily.
  const detailRefreshRequested = useRef(false)
  const requestDetailRefresh = useCallback(() => {
    detailRefreshRequested.current = true
    setRefreshing(true)
    setDetailRefreshSeq((current) => current + 1)
  }, [])
  const setDetailLoading = useCallback((loading: boolean) => {
    setLoading(loading)
    if (!loading) {
      setRefreshing(false)
    }
  }, [])
  const setItemDetail = useCallback(
    (
      item: ActionableTaskItem,
      update: (kept: DetailPayload | undefined) => DetailPayload | undefined,
      /** Left out by a change made here, such as a sent comment, which reads nothing else again. */
      readAt?: number
    ) => {
      const key = taskDetailKey(hostId, item)
      queryClient.setQueryData<DetailPayload>(key, update, {
        updatedAt: readAt ?? queryClient.getQueryState(key)?.dataUpdatedAt
      })
    },
    [hostId, queryClient]
  )
  // Items whose new state is on its way to the computer: a read landing meanwhile still has the old one.
  const savingItems = useRef(new Set<string>())
  const [{ actionItem, detailRequestItem, opens }, setShown] = useState<ShownItem>({
    actionItem: null,
    detailRequestItem: null,
    opens: 0
  })
  const owner = useRef({ item: actionItem, visit: {}, hostId, client, revision: 0, live: true })
  const lastOpen = useRef(0)
  useLayoutEffect(() => {
    const current = owner.current
    current.hostId = hostId
    if (current.client !== client) {
      current.revision += 1
      current.client = client
    }
  }, [client])
  useLayoutEffect(() => {
    owner.current.live = true
    let observed: { state: ConnectionState; generation: number | undefined } | null = null
    // One owner sees every raw (state, generation) change, including a down/up pair in one render.
    const reconcile = (state: ConnectionState) => {
      const generation = client?.getGeneration?.()
      if (observed?.state === state && Object.is(observed.generation, generation)) {
        return
      }
      const first = observed === null
      observed = { state, generation }
      if (first) {
        return
      }
      if (state !== 'connected') {
        owner.current.revision += 1
      }
    }
    const stop = client?.onStateChange(reconcile)
    if (client) {
      reconcile(client.getState())
    }
    return () => {
      stop?.()
      owner.current.live = false
      owner.current.revision += 1
    }
  }, [client])
  const publish = useCallback((update: ItemUpdate, kind: 'open' | 'hydrate') => {
    const current = owner.current
    const next = typeof update === 'function' ? update(current.item) : update
    if (
      kind === 'open' &&
      (next && taskItemIdentity(next)) !== (current.item && taskItemIdentity(current.item))
    ) {
      current.visit = {}
    }
    current.item = next
    // A function changes the open one.
    if (kind === 'open' && typeof update !== 'function') {
      lastOpen.current += 1
    }
    const opens = lastOpen.current
    setShown((shown) =>
      next === shown.actionItem
        ? { ...shown, opens }
        : {
            actionItem: next,
            detailRequestItem: kind === 'open' ? next : shown.detailRequestItem,
            opens
          }
    )
    return opens
  }, [])
  const unasked = useRef<Unasked>(null)
  // As it was shown beside the list without a tap: reading it starts nothing on the computer.
  const unaskedItem = useRef<ActionableTaskItem | null>(null)
  const setActionItem = useCallback(
    (update: ItemUpdate) => {
      const { item } = owner.current
      // Picked now, so its details are read again as someone's own.
      const again = item !== null && update === item && unaskedItem.current === item
      unasked.current = null
      // Dropped as it opens, its load still runs once and must know nobody asked.
      if (update !== null) {
        unaskedItem.current = null
      }
      return publish(again ? { ...item } : update, 'open')
    },
    [publish]
  )
  const showUnasked = useCallback(
    (item: ActionableTaskItem | null) => {
      setActionItem(item)
      unaskedItem.current = item
    },
    [setActionItem]
  )
  const hydrateActionItem = useCallback(
    (update: ItemUpdate) => publish(update, 'hydrate'),
    [publish]
  )
  // For a state change's result. Unlike claimPublication it outlives a dropped line: the change happened, or failed, either way.
  const claimItemResult = useCallback(
    (item: ActionableTaskItem) => {
      const current = owner.current
      const { hostId: selected } = current
      // Not the client: a reconnect replaces it on the same host.
      const isSameHost = () => current.live && current.hostId === selected
      return {
        isSameHost,
        /** The page's item in its new state, or as it was for none, with its details read again. */
        publishSuccess: (state: HostedItemState | null) => {
          if (state) {
            onStateChanged(item, state)
          }
          if (current.item && taskItemResultKey(current.item) === taskItemResultKey(item)) {
            setActionItem(
              (open) => open && (state ? withHostedItemState(open, state) : { ...open })
            )
          }
        }
      }
    },
    [onStateChanged, setActionItem]
  )
  const claimPublication = useCallback((item: TaskItem) => {
    const current = owner.current
    const { visit, client: selected, revision } = current
    const generation = selected?.getGeneration?.()
    return () => {
      return (
        current.live &&
        current.visit === visit &&
        current.client === selected &&
        current.revision === revision &&
        selected?.getState() === 'connected' &&
        selected.getGeneration?.() === generation &&
        (item.provider !== 'github' || sameGitHubTask(current.item, item))
      )
    }
  }, [])
  const [itemCommentDraft, setItemCommentDraft] = useTaskCommentDraft(hostId, actionItem)
  const { detail: detailPayload } = useTaskDetail(hostId, actionItem)
  return {
    actionItem,
    detailRequestItem,
    opens,
    setActionItem,
    showUnasked,
    unasked,
    unaskedItem,
    hydrateActionItem,
    claimPublication,
    claimItemResult,
    savingItems,
    detailPayload,
    setItemDetail,
    detailLoading,
    detailRefreshing,
    setDetailLoading,
    detailError,
    setDetailError,
    detailRefreshSeq,
    detailRefreshRequested,
    requestDetailRefresh,
    itemCommentDraft,
    setItemCommentDraft
  }
}

export type OpenTaskItem = ReturnType<typeof useOpenTaskItem>
