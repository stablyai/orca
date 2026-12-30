import { useCallback, useLayoutEffect, useMemo, useRef, useState, type SetStateAction } from 'react'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import type { ConnectionState } from '../../transport/connection/connection-state'
import type { ActionableTaskItem, TaskItem } from '../mobile-tasks-project-workspace-types'
import type { DetailPayload } from '../mobile-tasks-provider-detail-types'
import { sameGitHubTask, taskItemIdentity, taskItemResultKey } from './github-task-identity'
import { groupDetailComments } from './mobile-tasks-item-comments'
import { withHostedItemState, type HostedItemState } from './mobile-tasks-item-mapping'
import { useTaskCommentDraft } from './task-draft-rows'

type ItemUpdate = SetStateAction<ActionableTaskItem | null>
type ShownItem = {
  actionItem: ActionableTaskItem | null
  /** The item whose details are read; details that fill in the open item do not read them again. */
  detailRequestItem: ActionableTaskItem | null
}

type LoadedDetail = {
  item: string
  payload: DetailPayload
  readAt: number
  /** False once a drop or a newer read retired it: still shown, but nothing acts on it. */
  current: boolean
}

/** The one task open on the page: which item, its details and its comment draft. */
export function useOpenTaskItem(hostId: string | undefined, client: RpcClient | null) {
  const [loadedDetail, setLoadedDetail] = useState<LoadedDetail | null>(null)
  const [detailLoading, setDetailLoading] = useState(false)
  const [detailError, setDetailError] = useState('')
  const [detailRefreshSeq, setDetailRefreshSeq] = useState(0)
  // Set only by the user's explicit Refresh and consumed by the load it starts; other reloads read ordinarily.
  const detailRefreshRequested = useRef(false)
  const requestDetailRefresh = useCallback(() => {
    detailRefreshRequested.current = true
    setDetailRefreshSeq((current) => current + 1)
  }, [])
  const loadedComments = loadedDetail?.payload.comments
  const detailCommentGroups = useMemo(
    () => groupDetailComments(loadedComments ?? []),
    [loadedComments]
  )
  const [{ actionItem, detailRequestItem }, setShown] = useState<ShownItem>({
    actionItem: null,
    detailRequestItem: null
  })
  const owner = useRef({ item: actionItem, visit: {}, hostId, client, revision: 0, live: true })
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
  const setDetailPayload = useCallback((update: SetStateAction<DetailPayload | null>) => {
    const open = owner.current.item
    const item = open && taskItemResultKey(open)
    const readAt = Date.now()
    setLoadedDetail((last) => {
      const payload =
        typeof update === 'function' ? update(last?.current ? last.payload : null) : update
      if (item && payload) {
        // A comment just sent is added in place, which reads nothing else again.
        const added = typeof update === 'function' && last?.current
        return { item, payload, readAt: added ? last.readAt : readAt, current: true }
      }
      return last && last.item === item ? { ...last, current: false } : null
    })
  }, [])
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
    setShown((shown) =>
      next === shown.actionItem
        ? shown
        : { actionItem: next, detailRequestItem: kind === 'open' ? next : shown.detailRequestItem }
    )
  }, [])
  const setActionItem = useCallback((update: ItemUpdate) => publish(update, 'open'), [publish])
  const hydrateActionItem = useCallback(
    (update: ItemUpdate) => publish(update, 'hydrate'),
    [publish]
  )
  // For a state change's result. Unlike claimPublication it outlives a dropped line: the change happened, or failed, either way.
  const claimItemResult = useCallback(
    (item: ActionableTaskItem) => {
      const current = owner.current
      const { visit, hostId: selected } = current
      // Not the client: a reconnect replaces it on the same host.
      const isSameHost = () => current.live && current.hostId === selected
      return {
        isSameHost,
        /** Closes the page the change was started from; the item opened again stays, in its new state. */
        publishSuccess: (state: HostedItemState | null) => {
          if (!isSameHost() || !current.item) {
            return
          }
          if (current.visit === visit) {
            setActionItem(null)
          } else if (state && taskItemResultKey(current.item) === taskItemResultKey(item)) {
            // Not hydrate: this reads the details again, as a read still under way holds the old state.
            setActionItem(withHostedItemState(current.item, state))
          }
        }
      }
    },
    [setActionItem]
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
  const [itemCommentDraft, setItemCommentDraft] = useTaskCommentDraft(actionItem)
  const shownDetail =
    actionItem && loadedDetail?.item === taskItemResultKey(actionItem) ? loadedDetail : null
  return {
    actionItem,
    detailRequestItem,
    setActionItem,
    hydrateActionItem,
    claimPublication,
    claimItemResult,
    detailPayload: shownDetail?.current ? shownDetail.payload : null,
    shownDetail,
    setDetailPayload,
    detailLoading,
    setDetailLoading,
    detailError,
    setDetailError,
    detailRefreshSeq,
    detailRefreshRequested,
    requestDetailRefresh,
    detailCommentGroups,
    itemCommentDraft,
    setItemCommentDraft
  }
}

export type OpenTaskItem = ReturnType<typeof useOpenTaskItem>
