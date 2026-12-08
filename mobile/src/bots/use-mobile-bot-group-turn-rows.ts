import { useCallback, useEffect, useRef, useState } from 'react'
import type {
  AgentJournalRenderItem,
  AgentJournalTurnItem
} from '../../../src/shared/agent-session/journal/agent-session-journal-types'
import {
  botGroupSavedTurnNoReplyKind,
  botGroupSavedTurnStatus,
  botGroupTurnHasSavedEnd,
  type BotGroupTurn
} from '../../../src/shared/bots/bot-group'
import type { Translate } from '../i18n/mobile-i18n'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'
import { groupTurnRows } from './bot-group-operations'

const NO_ITEMS: AgentJournalRenderItem[] = []

/** Fetches an aged-out group turn's journal rows once on expand, aborting on collapse, hide or unmount. */
export function useMobileBotGroupTurnRows({
  client,
  groupId,
  threadId,
  operationId,
  hasFrozenItems,
  journalItems,
  visible
}: {
  client: RpcClient
  groupId?: string
  threadId?: string
  operationId: string
  hasFrozenItems: boolean
  journalItems: AgentJournalRenderItem[]
  visible: boolean
}): {
  items: AgentJournalRenderItem[]
  expanded: boolean
  toggleExpanded: () => void
} {
  const [expanded, setExpanded] = useState(false)
  const [fetched, setFetched] = useState<{
    key: string
    items: AgentJournalRenderItem[]
  } | null>(null)
  const abortRef = useRef<AbortController | null>(null)
  const inFlightRef = useRef<string | null>(null)
  const fetchKey = `${groupId ?? ''}\0${threadId ?? ''}\0${operationId}`

  useEffect(() => {
    if (!visible) {
      abortRef.current?.abort()
      abortRef.current = null
      inFlightRef.current = null
    }
    return () => {
      abortRef.current?.abort()
      abortRef.current = null
      inFlightRef.current = null
    }
  }, [client, fetchKey, visible])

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
      !visible ||
      !groupId ||
      hasFrozenItems ||
      journalItems.length > 0 ||
      fetched?.key === fetchKey ||
      inFlightRef.current === fetchKey
    ) {
      return
    }
    abortRef.current?.abort()
    const controller = new AbortController()
    abortRef.current = controller
    inFlightRef.current = fetchKey
    void groupTurnRows
      .request(
        client,
        { groupId, ...(threadId ? { threadId } : {}), operationId },
        { signal: controller.signal, failWhenDisconnected: true }
      )
      .then((response) => {
        if (!controller.signal.aborted) {
          const { items } = groupTurnRows.interpret(response)
          setFetched({ key: fetchKey, items })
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
    client,
    expanded,
    fetchKey,
    fetched?.key,
    groupId,
    hasFrozenItems,
    journalItems.length,
    operationId,
    threadId,
    visible
  ])

  const loadedItems = fetched?.key === fetchKey ? fetched.items : NO_ITEMS
  return {
    items: journalItems.length > 0 ? journalItems : loadedItems,
    expanded,
    toggleExpanded
  }
}

export function deriveMobileBotGroupTurnHeader({
  turn,
  clock,
  queued,
  shownCount,
  t
}: {
  turn: BotGroupTurn
  clock: AgentJournalTurnItem | null
  queued: boolean | undefined
  shownCount: number
  t: Translate
}) {
  const settledClock = clock && clock.state !== 'running' ? clock : null
  const finished = botGroupTurnHasSavedEnd(turn)
  const working = !finished && clock?.state === 'running' && !turn.revoked
  const savedStatus = !settledClock && !turn.error ? botGroupSavedTurnStatus(turn) : null
  const savedEnded = savedStatus !== null && 'ended' in savedStatus
  const waiting = !finished && !clock && !turn.error
  const membershipEnded = turn.revoked && !finished && clock?.state !== 'completed'
  const pendingLabel = membershipEnded
    ? t('bots.groups.memberRemoved', 'Member removed')
    : waiting
      ? queued
        ? t('chat.queuedMessages.queuedState', 'Queued')
        : t('bots.groups.starting', 'Starting…')
      : turn.error
        ? t('bots.groups.notStarted', 'Not started')
        : savedEnded
          ? t('session.agentChildRow.ended', 'Ended')
          : undefined
  const workedSeconds = settledClock
    ? (settledClock.durationMs ??
        (settledClock.completedAt !== undefined && settledClock.startedAt !== undefined
          ? settledClock.completedAt - settledClock.startedAt
          : 0)) / 1000
    : savedStatus && 'workedSeconds' in savedStatus
      ? savedStatus.workedSeconds
      : working
        ? null
        : 0
  const verdict = settledClock
    ? settledClock.outcome
    : savedStatus && 'workedSeconds' in savedStatus
      ? savedStatus.verdict
      : clock?.outcome
  const noReplyKind =
    !settledClock && !turn.error && shownCount === 0 ? botGroupSavedTurnNoReplyKind(turn) : null
  const noReplyLabel =
    noReplyKind === 'stopped'
      ? t('bots.groups.stoppedBeforeReply', 'Stopped before replying')
      : noReplyKind === 'no-reply'
        ? t('bots.groups.noReply', 'Ended without a reply')
        : null
  return {
    finished,
    working,
    settled: finished || (clock !== null && !working),
    hasSavedStatus: savedStatus !== null,
    pendingLabel,
    workedSeconds,
    verdict,
    noReplyLabel
  }
}
