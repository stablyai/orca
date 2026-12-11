import { useCallback, useEffect, useRef, useState } from 'react'
import { callBotRpc } from '@/lib/bot-hosts'
import type { AgentJournalRenderItem } from '../../../../shared/agent-session/journal/agent-session-journal-types'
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
