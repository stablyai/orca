import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { callBotRpc } from '@/lib/bot-hosts'
import type { AgentJournalRenderItem } from '../../../../shared/agent-session/journal/agent-session-journal-types'
import type { BotGroupMessage } from '../../../../shared/bots/bot-group'
import type { ExecutionHostId } from '../../../../shared/execution-host/execution-host'

const NO_ITEMS: AgentJournalRenderItem[] = []

/** Fetches an aged-out group turn's journal rows once on header expand, aborting on collapse or unmount. */
export function useBotGroupTurnRows({
  hostId,
  groupId,
  threadId,
  operationId,
  hasFrozenItems,
  journalItems
}: {
  hostId: ExecutionHostId
  groupId?: string
  threadId?: string
  operationId: string
  hasFrozenItems: boolean
  journalItems: AgentJournalRenderItem[]
}): {
  items: AgentJournalRenderItem[]
  expanded: boolean
  toggleExpanded: () => void
} {
  const [expanded, setExpanded] = useState(false)
  const [fetched, setFetched] = useState<{
    operationId: string
    items: AgentJournalRenderItem[]
  } | null>(null)
  const abortRef = useRef<AbortController | null>(null)
  const inFlightRef = useRef<string | null>(null)

  useEffect(
    () => () => {
      abortRef.current?.abort()
      abortRef.current = null
      inFlightRef.current = null
    },
    [hostId, groupId, threadId, operationId]
  )

  const toggleExpanded = useCallback(() => {
    const nextExpanded = !expanded
    setExpanded(nextExpanded)
    if (!nextExpanded) {
      abortRef.current?.abort()
      abortRef.current = null
      inFlightRef.current = null
      return
    }
    if (
      !groupId ||
      hasFrozenItems ||
      journalItems.length > 0 ||
      fetched?.operationId === operationId ||
      inFlightRef.current === operationId
    ) {
      return
    }
    abortRef.current?.abort()
    const controller = new AbortController()
    abortRef.current = controller
    inFlightRef.current = operationId
    void callBotRpc<{ items: AgentJournalRenderItem[] }>(
      { hostId },
      'bots.groups.turnRows',
      { groupId, ...(threadId ? { threadId } : {}), operationId },
      { signal: controller.signal, abortableLocal: true }
    )
      .then((result) => {
        if (!controller.signal.aborted) {
          setFetched({ operationId, items: result.items })
        }
      })
      .catch(() => undefined)
      .finally(() => {
        if (abortRef.current === controller) {
          abortRef.current = null
          inFlightRef.current = null
        }
      })
  }, [
    expanded,
    fetched?.operationId,
    groupId,
    hasFrozenItems,
    hostId,
    journalItems.length,
    operationId,
    threadId
  ])

  const loadedItems = fetched?.operationId === operationId ? fetched.items : NO_ITEMS
  return {
    items: journalItems.length > 0 ? journalItems : loadedItems,
    expanded,
    toggleExpanded
  }
}

type TurnRows = { expanded: boolean; fetched: AgentJournalRenderItem[] | null }
type TurnPlacement = { postId?: string; operationId: string }
type TurnRow = { placement: TurnPlacement; view: TurnRows; request?: AbortController }
type FetchRows = (signal: AbortSignal) => Promise<{ items: AgentJournalRenderItem[] }>
const CLOSED: TurnRows = { expanded: false, fetched: null }
const NO_EXPANDED_POSTS: readonly string[] = []
const observeNoExpansion = () => () => undefined
const emptyExpansion = () => NO_EXPANDED_POSTS

function placementKey(postId: string, operationId: string): string {
  return JSON.stringify([postId, operationId])
}

// A row can leave the viewport while its place in this room, and its pending journal read, still exist.
export class BotGroupTurnRowsOwner {
  private readonly rows = new Map<string, TurnRow>()
  private readonly listeners = new Map<string, Set<() => void>>()
  private readonly expansionListeners = new Set<() => void>()
  private expandedPosts = NO_EXPANDED_POSTS

  constructor(readonly scopeKey: string) {}

  get(key: string): TurnRows {
    return this.rows.get(key)?.view ?? CLOSED
  }

  subscribe(key: string, listener: () => void): () => void {
    const listeners = this.listeners.get(key) ?? new Set()
    this.listeners.set(key, listeners)
    listeners.add(listener)
    return () => {
      listeners.delete(listener)
      if (listeners.size === 0) {
        this.listeners.delete(key)
      }
    }
  }

  private update(key: string, row: TurnRow, view: TurnRows): void {
    const expansionChanged = row.view.expanded !== view.expanded
    row.view = view
    if (expansionChanged && row.placement.postId !== undefined) {
      this.publishExpansion()
    }
    this.listeners.get(key)?.forEach((listener) => listener())
  }

  private discard(key: string, row: TurnRow): void {
    this.rows.delete(key)
    row.request?.abort()
  }

  expandedPostIds = () => this.expandedPosts

  observeExpansion = (listener: () => void) => {
    this.expansionListeners.add(listener)
    return () => {
      this.expansionListeners.delete(listener)
    }
  }

  private publishExpansion(): void {
    const expanded = new Set<string>()
    for (const { placement, view } of this.rows.values()) {
      if (view.expanded && placement.postId !== undefined) {
        expanded.add(placement.postId)
      }
    }
    if (
      this.expandedPosts.length !== expanded.size ||
      !this.expandedPosts.every((id) => expanded.has(id))
    ) {
      this.expandedPosts = expanded.size === 0 ? NO_EXPANDED_POSTS : [...expanded]
      this.expansionListeners.forEach((listener) => listener())
    }
  }

  retain(messages: readonly Pick<BotGroupMessage, 'id' | 'turns'>[]): void {
    if (this.rows.size === 0) {
      return
    }
    const byPost = new Map(messages.map((message) => [message.id, message]))
    let discardedExpansion = false
    for (const [key, row] of this.rows) {
      const { postId, operationId } = row.placement
      const post = postId === undefined ? undefined : byPost.get(postId)
      if (!post?.turns.some((turn) => turn.operationId === operationId)) {
        discardedExpansion = discardedExpansion || row.view.expanded
        this.discard(key, row)
      }
    }
    if (discardedExpansion) {
      this.publishExpansion()
    }
  }

  dispose(): void {
    for (const [key, row] of this.rows) {
      this.discard(key, row)
    }
    this.publishExpansion()
  }

  toggle(key: string, placement: TurnPlacement, fetchRows?: FetchRows): void {
    const row: TurnRow = this.rows.get(key) ?? { placement, view: CLOSED }
    this.rows.set(key, row)
    if (row.view.expanded) {
      row.request?.abort()
      row.request = undefined
      if (row.view.fetched === null) {
        this.rows.delete(key)
      }
      this.update(key, row, { ...row.view, expanded: false })
      return
    }

    this.update(key, row, { ...row.view, expanded: true })
    if (!fetchRows || row.view.fetched !== null || row.request) {
      return
    }
    const request = new AbortController()
    row.request = request
    void fetchRows(request.signal)
      .then(({ items }) => {
        if (!request.signal.aborted) {
          this.update(key, row, { ...row.view, fetched: items })
        }
      })
      .catch(() => undefined)
      .finally(() => {
        if (row.request === request) {
          row.request = undefined
        }
      })
  }
}

export function useBotGroupExpandedPosts(owner?: BotGroupTurnRowsOwner): readonly string[] {
  const read = owner?.expandedPostIds ?? emptyExpansion
  return useSyncExternalStore(owner?.observeExpansion ?? observeNoExpansion, read, read)
}

export function useBotGroupTurnRowsOwner(
  scopeKey: string,
  messages: readonly Pick<BotGroupMessage, 'id' | 'turns'>[]
): BotGroupTurnRowsOwner {
  const owner = useMemo(() => new BotGroupTurnRowsOwner(scopeKey), [scopeKey])
  useEffect(() => () => owner.dispose(), [owner])
  useEffect(() => owner.retain(messages), [messages, owner])
  return owner
}

export function useMeasuredBotGroupTurnRows({
  hostId,
  groupId,
  threadId,
  operationId,
  transcriptPostId,
  turnRowsOwner,
  hasFrozenItems,
  journalItems
}: {
  hostId: ExecutionHostId
  groupId?: string
  threadId?: string
  operationId: string
  transcriptPostId: string
  turnRowsOwner: BotGroupTurnRowsOwner
  hasFrozenItems: boolean
  journalItems: AgentJournalRenderItem[]
}): { items: AgentJournalRenderItem[]; expanded: boolean; toggleExpanded: () => void } {
  const key = placementKey(transcriptPostId, operationId)
  const owner = turnRowsOwner
  const subscribe = useCallback(
    (listener: () => void) => owner.subscribe(key, listener),
    [key, owner]
  )
  const snapshot = useCallback(() => owner.get(key), [key, owner])
  const { expanded, fetched } = useSyncExternalStore(subscribe, snapshot, snapshot)
  const canFetch = Boolean(groupId) && !hasFrozenItems && journalItems.length === 0
  const toggleExpanded = useCallback(() => {
    owner.toggle(
      key,
      { postId: transcriptPostId, operationId },
      canFetch
        ? (signal) =>
            callBotRpc<{ items: AgentJournalRenderItem[] }>(
              { hostId },
              'bots.groups.turnRows',
              { groupId, ...(threadId ? { threadId } : {}), operationId },
              { signal, abortableLocal: true }
            )
        : undefined
    )
  }, [canFetch, groupId, hostId, key, operationId, owner, threadId, transcriptPostId])

  return {
    items: journalItems.length > 0 ? journalItems : (fetched ?? NO_ITEMS),
    expanded,
    toggleExpanded
  }
}
