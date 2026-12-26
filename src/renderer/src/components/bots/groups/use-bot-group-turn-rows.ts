import { useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react'
import { callBotRpc } from '@/lib/bot-hosts'
import { splitBotGroupAgentSwitch } from '../../../../../shared/bots/groups/bot-group-agent-switch-line'
import type { AgentJournalRenderItem } from '../../../../../shared/agent-session/journal/agent-session-journal-types'
import type { ExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import {
  NativeChatViewTabContext,
  readNativeChatViewMemory,
  writeNativeChatViewMemory
} from '../../native-chat/pane/ownership/native-chat-view-memory'

const NO_ITEMS: AgentJournalRenderItem[] = []
const EXPANDED_TURNS_MEMORY_KEY = 'bot-group-expanded-turns'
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
}): ReturnType<typeof splitBotGroupAgentSwitch> & {
  expanded: boolean
  toggleExpanded: () => void
} {
  const viewTab = useContext(NativeChatViewTabContext)
  const [expanded, setExpanded] = useState(() =>
    Boolean(
      viewTab &&
      readNativeChatViewMemory<Map<string, AgentJournalRenderItem[]>>(
        viewTab,
        EXPANDED_TURNS_MEMORY_KEY
      )?.has(operationId)
    )
  )
  const [fetched, setFetched] = useState<{
    operationId: string
    items: AgentJournalRenderItem[]
  } | null>(() => {
    const cached = viewTab
      ? readNativeChatViewMemory<Map<string, AgentJournalRenderItem[]>>(
          viewTab,
          EXPANDED_TURNS_MEMORY_KEY
        )?.get(operationId)
      : undefined
    return cached && cached.length > 0 ? { operationId, items: cached } : null
  })
  const abortRef = useRef<AbortController | null>(null)
  const inFlightRef = useRef<string | null>(null)

  const writeExpanded = useCallback(
    (items: AgentJournalRenderItem[] | null) => {
      if (!viewTab) {
        return
      }
      // Read the live per-tab map at write time so sibling mounted turns never overwrite each other.
      const existing = readNativeChatViewMemory<Map<string, AgentJournalRenderItem[]>>(
        viewTab,
        EXPANDED_TURNS_MEMORY_KEY
      )
      if (items === null) {
        if (!existing) {
          return
        }
        existing.delete(operationId)
        writeNativeChatViewMemory(
          viewTab,
          EXPANDED_TURNS_MEMORY_KEY,
          existing.size > 0 ? existing : undefined
        )
        return
      }
      const map = existing ?? new Map<string, AgentJournalRenderItem[]>()
      rememberExpandedTurn(map, operationId, items)
      if (!existing) {
        writeNativeChatViewMemory(viewTab, EXPANDED_TURNS_MEMORY_KEY, map)
      }
    },
    [operationId, viewTab]
  )

  const startFetch = useCallback(() => {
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
          writeExpanded(result.items)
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
    fetched?.operationId,
    groupId,
    hasFrozenItems,
    hostId,
    journalItems.length,
    operationId,
    threadId,
    writeExpanded
  ])

  // Resume fetching if a remounted expanded turn had its prior in-flight fetch aborted on unmount.
  useEffect(() => {
    if (expanded) {
      startFetch()
    }
  }, [expanded, startFetch])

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
      writeExpanded(null)
      abortRef.current?.abort()
      abortRef.current = null
      inFlightRef.current = null
      return
    }
    writeExpanded(fetched?.operationId === operationId ? fetched.items : NO_ITEMS)
  }, [expanded, fetched, operationId, writeExpanded])

  const loadedItems = fetched?.operationId === operationId ? fetched.items : NO_ITEMS
  const rows = journalItems.length > 0 ? journalItems : loadedItems
  const split = useMemo(() => splitBotGroupAgentSwitch(rows), [rows])
  return {
    ...split,
    expanded,
    toggleExpanded
  }
}
