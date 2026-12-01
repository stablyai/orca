import { memo, useEffect, useMemo, useRef } from 'react'
import type { RuntimeClientTarget } from '../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { useStructuredAgentSession } from '../native-chat/session/structured/use-structured-agent-session'
import {
  createBotGroupJournalIndexer,
  type indexBotGroupJournal,
  type BotGroupTurn
} from '../../../../shared/bots/bot-group'
import {
  BOT_GROUP_MAX_FALLBACK_OLDER_PAGES,
  botGroupMissingHistoryReason
} from '../../../../shared/bots/bot-group-history-paging'
export type BotGroupSession = ReturnType<typeof useStructuredAgentSession> & {
  groupTurnItems: ReturnType<typeof indexBotGroupJournal>
}
export const BotGroupSessionReader = memo(function BotGroupSessionReader({
  target,
  turn,
  visible,
  report
}: {
  /** The group's host, which runs its members' sessions. */
  target: RuntimeClientTarget
  turn: Pick<BotGroupTurn, 'sessionId' | 'agent'> & {
    operationIds: readonly string[]
    operationCreatedAt?: ReadonlyMap<string, number>
  }
  visible: boolean
  report: (sessionId: string, session: BotGroupSession | null) => void
}): null {
  const controller = useStructuredAgentSession({
    sessionId: turn.sessionId,
    agent: turn.agent,
    target,
    isVisible: visible,
    queueFollowUps: true
  })
  const indexJournal = useMemo(() => createBotGroupJournalIndexer(), [])
  const groupTurnItems = useMemo(
    () =>
      indexJournal(
        { items: controller.journalItems, submissions: controller.submissions },
        turn.operationIds
      ),
    [indexJournal, controller.journalItems, controller.submissions, turn.operationIds]
  )
  const { readCurrent, hasOlder, loadingOlder, loadOlder } = controller
  const holdsQueuedMessage = controller.queuedMessages.holds
  const mountedRef = useRef(true)
  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
    }
  }, [])
  const autoPagingRef = useRef<{
    sessionId: string
    fallbackPages: number
    lastAttemptedSequence: number | null
  }>({ sessionId: turn.sessionId, fallbackPages: 0, lastAttemptedSequence: null })
  useEffect(() => {
    if (autoPagingRef.current.sessionId !== turn.sessionId) {
      autoPagingRef.current = {
        sessionId: turn.sessionId,
        fallbackPages: 0,
        lastAttemptedSequence: null
      }
    }
    const oldestSequence = controller.journalItems[0]?.sequence ?? null
    if (
      !readCurrent ||
      !hasOlder ||
      loadingOlder ||
      (oldestSequence !== null && autoPagingRef.current.lastAttemptedSequence === oldestSequence)
    ) {
      return
    }
    const missingIds = turn.operationIds.filter((id) => groupTurnItems(id).length === 0)
    const reason = botGroupMissingHistoryReason(
      { items: controller.journalItems, submissions: controller.submissions },
      missingIds,
      { isQueued: holdsQueuedMessage, operationCreatedAt: turn.operationCreatedAt }
    )
    if (
      reason === null ||
      (reason === 'fallback' &&
        autoPagingRef.current.fallbackPages >= BOT_GROUP_MAX_FALLBACK_OLDER_PAGES)
    ) {
      return
    }
    if (reason === 'fallback') {
      autoPagingRef.current.fallbackPages += 1
    }
    autoPagingRef.current.lastAttemptedSequence = oldestSequence
    const requestSessionId = turn.sessionId
    void loadOlder().then((result) => {
      if (
        mountedRef.current &&
        autoPagingRef.current.sessionId === requestSessionId &&
        result === 'superseded'
      ) {
        autoPagingRef.current.lastAttemptedSequence = null
      }
    })
  }, [
    readCurrent,
    hasOlder,
    loadingOlder,
    loadOlder,
    turn.sessionId,
    turn.operationIds,
    turn.operationCreatedAt,
    groupTurnItems,
    holdsQueuedMessage,
    controller.journalItems,
    controller.submissions
  ])
  const session = useMemo(() => ({ ...controller, groupTurnItems }), [controller, groupTurnItems])
  useEffect(() => {
    report(turn.sessionId, session)
  }, [turn.sessionId, report, session])
  useEffect(() => () => report(turn.sessionId, null), [turn.sessionId, report])
  return null
})
