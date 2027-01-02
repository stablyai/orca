import { useCallback, useEffect, useRef, useState } from 'react'
import type {
  AgentJournalRenderItem,
  AgentJournalTurnItem
} from '#shared/agent-session/journal/agent-session-journal-types'
import {
  botGroupSavedTurnNoReplyKind,
  botGroupSavedTurnStatus,
  botGroupTurnHasSavedEnd,
  type BotGroupTurn
} from '#shared/bots/groups/bot-group'
import type { Translate } from '../i18n/mobile-i18n'
import { isHostNotConnectedError } from '../query/host-query-errors'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'
import { groupTurnRows } from './bot-group-operations'

const NO_ITEMS: AgentJournalRenderItem[] = []

function hasSettledTurnLifecycle(items: readonly AgentJournalRenderItem[]): boolean {
  return items.some((item) => item.body.kind === 'turn' && item.body.state !== 'running')
}

/** The member's request and the turn's own record draw nothing when a turn unfolds. */
function hasTurnSteps(items: readonly AgentJournalRenderItem[]): boolean {
  return items.some(
    ({ body }) => body.kind !== 'turn' && !(body.kind === 'message' && body.role === 'user')
  )
}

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
  const [expandedKey, setExpandedKey] = useState<string | null>(null)
  const [fetched, setFetched] = useState<{
    key: string
    items: AgentJournalRenderItem[]
  } | null>(null)
  const abortRef = useRef<AbortController | null>(null)
  const inFlightRef = useRef<string | null>(null)
  const fetchKey = `${groupId ?? ''}\0${threadId ?? ''}\0${operationId}`
  const expanded = expandedKey === fetchKey
  const hasSettledJournal = hasSettledTurnLifecycle(journalItems)
  const heldStepsRef = useRef(false)

  useEffect(() => {
    heldStepsRef.current = hasTurnSteps(journalItems)
  }, [journalItems])

  useEffect(() => {
    if (!visible && abortRef.current) {
      abortRef.current.abort()
      abortRef.current = null
      inFlightRef.current = null
    }
  }, [visible])

  useEffect(
    () => () => {
      if (abortRef.current) {
        abortRef.current.abort()
        abortRef.current = null
        inFlightRef.current = null
      }
    },
    [client, fetchKey]
  )

  const toggleExpanded = useCallback(() => {
    const nextExpanded = !expanded
    if (!nextExpanded) {
      setExpandedKey(null)
      abortRef.current?.abort()
      abortRef.current = null
      inFlightRef.current = null
      return
    }
    const needsFetch =
      Boolean(groupId) && !hasFrozenItems && !hasSettledJournal && fetched?.key !== fetchKey
    if (needsFetch && !visible) {
      return
    }
    setExpandedKey(fetchKey)
    if (!needsFetch || !groupId || inFlightRef.current === fetchKey) {
      return
    }
    abortRef.current?.abort()
    const controller = new AbortController()
    controller.signal.addEventListener(
      'abort',
      () => setExpandedKey((current) => (current === fetchKey ? null : current)),
      { once: true }
    )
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
      .catch((error: unknown) => {
        // Nothing to show: collapsed, so the next tap asks again.
        if (!heldStepsRef.current && isHostNotConnectedError(error) && !controller.signal.aborted) {
          setExpandedKey((current) => (current === fetchKey ? null : current))
        }
      })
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
    hasSettledJournal,
    operationId,
    threadId,
    visible
  ])

  const loadedItems = fetched?.key === fetchKey ? fetched.items : NO_ITEMS
  return {
    items:
      hasFrozenItems || hasSettledJournal
        ? journalItems
        : loadedItems.length > 0
          ? loadedItems
          : journalItems,
    expanded,
    toggleExpanded
  }
}

function groupTurnStatusLabel(
  {
    membershipEnded,
    waiting,
    queued,
    notStarted,
    savedEnded
  }: {
    membershipEnded: boolean | undefined
    waiting: boolean
    queued: boolean | undefined
    notStarted: boolean
    savedEnded: boolean
  },
  t: Translate
): string | undefined {
  if (membershipEnded) {
    return t('bots.groups.memberRemoved', 'Member removed')
  }
  if (waiting) {
    return queued
      ? t('chat.queuedMessages.queuedState', 'Queued')
      : t('bots.groups.starting', 'Starting…')
  }
  if (notStarted) {
    return t('bots.groups.notStarted', 'Not started')
  }
  return savedEnded ? t('session.agentChildRow.ended', 'Ended') : undefined
}

function settledClockMs({ durationMs, startedAt, completedAt }: AgentJournalTurnItem): number {
  if (durationMs != null) {
    return durationMs
  }
  return completedAt !== undefined && startedAt !== undefined ? completedAt - startedAt : 0
}

/** The host's own clock first, then what the turn saved. `workedSeconds` is null while it runs. */
function groupTurnResult(
  clock: AgentJournalTurnItem | null,
  savedStatus: ReturnType<typeof botGroupSavedTurnStatus>,
  working: boolean
) {
  if (clock && clock.state !== 'running') {
    return { workedSeconds: settledClockMs(clock) / 1000, verdict: clock.outcome }
  }
  if (savedStatus && 'workedSeconds' in savedStatus) {
    return { workedSeconds: savedStatus.workedSeconds, verdict: savedStatus.verdict }
  }
  return { workedSeconds: working ? null : 0, verdict: clock?.outcome }
}

export function deriveMobileBotGroupTurnHeader({
  turn,
  clock,
  queued,
  refused,
  t
}: {
  turn: BotGroupTurn
  clock: AgentJournalTurnItem | null
  queued: boolean | undefined
  /** The turn's message was refused and Orca does not send it again. */
  refused: boolean
  t: Translate
}) {
  const finished = botGroupTurnHasSavedEnd(turn)
  const working = !finished && clock?.state === 'running' && !turn.revoked
  const notStarted = refused || Boolean(turn.error)
  const clockSettled = clock ? clock.state !== 'running' : false
  const savedStatus = !clockSettled && !notStarted ? botGroupSavedTurnStatus(turn) : null
  return {
    finished,
    working,
    settled: finished || (clock !== null && !working),
    notStarted,
    hasSavedStatus: savedStatus !== null,
    pendingLabel: groupTurnStatusLabel(
      {
        membershipEnded: turn.revoked && !finished && clock?.state !== 'completed',
        waiting: !finished && !clock && !notStarted,
        queued,
        notStarted,
        savedEnded: savedStatus !== null && 'ended' in savedStatus
      },
      t
    ),
    ...groupTurnResult(clock, savedStatus, working)
  }
}

export function deriveMobileBotGroupTurnNoReply({
  turn,
  clock,
  notStarted,
  shownCount,
  t
}: {
  turn: BotGroupTurn
  clock: AgentJournalTurnItem | null
  notStarted: boolean
  shownCount: number
  t: Translate
}): string | null {
  const settledClock = clock && clock.state !== 'running' ? clock : null
  const noReplyKind =
    (!settledClock || turn.continuedBy !== undefined) && !notStarted && shownCount === 0
      ? botGroupSavedTurnNoReplyKind(turn)
      : null
  return noReplyKind === 'stopped'
    ? t('bots.groups.stoppedBeforeReply', 'Stopped before replying')
    : noReplyKind === 'no-reply'
      ? t('bots.groups.noReply', 'Ended without a reply')
      : noReplyKind === 'continued'
        ? t('bots.groups.continuedInNextMessage', 'Continued with your next message')
        : null
}
