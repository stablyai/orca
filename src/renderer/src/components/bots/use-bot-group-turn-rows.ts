import { useCallback, useEffect, useRef, useState } from 'react'
import { callBotRpc } from '@/lib/bot-hosts'
import type { AgentJournalRenderItem } from '../../../../shared/agent-session/journal/agent-session-journal-types'
import type { ExecutionHostId } from '../../../../shared/execution-host/execution-host'
import { useNativeChatViewMemory } from '../native-chat/pane/ownership/native-chat-view-memory'

const NO_ITEMS: AgentJournalRenderItem[] = []
const MAX_KEPT_EXPANDED_TURNS = 32

function rememberExpandedTurn(
  cache: Map<string, AgentJournalRenderItem[]>,
  operationId: string,
  items: AgentJournalRenderItem[]
): void {
  cache.delete(operationId)
  cache.set(operationId, items)
  while (cache.size > MAX_KEPT_EXPANDED_TURNS) {
    const oldest = cache.keys().next().value
    if (oldest === undefined) {
      break
    }
    cache.delete(oldest)
  }
}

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
  const expandedTurnsMemory = useNativeChatViewMemory<Map<string, AgentJournalRenderItem[]>>(
    'bot-group-expanded-turns'
  )
  const [expanded, setExpanded] = useState(() =>
    Boolean(expandedTurnsMemory.saved?.has(operationId))
  )
  const [fetched, setFetched] = useState<{
    operationId: string
    items: AgentJournalRenderItem[]
  } | null>(() => {
    const cached = expandedTurnsMemory.saved?.get(operationId)
    return cached && cached.length > 0 ? { operationId, items: cached } : null
  })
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
    const map = expandedTurnsMemory.saved ?? new Map<string, AgentJournalRenderItem[]>()
    if (!nextExpanded) {
      map.delete(operationId)
      expandedTurnsMemory.write(map.size > 0 ? map : undefined)
      abortRef.current?.abort()
      abortRef.current = null
      inFlightRef.current = null
      return
    }
    rememberExpandedTurn(
      map,
      operationId,
      fetched?.operationId === operationId ? fetched.items : NO_ITEMS
    )
    expandedTurnsMemory.write(map)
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
          const nextMap = expandedTurnsMemory.saved ?? new Map<string, AgentJournalRenderItem[]>()
          rememberExpandedTurn(nextMap, operationId, result.items)
          expandedTurnsMemory.write(nextMap)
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
    expandedTurnsMemory,
    fetched,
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
