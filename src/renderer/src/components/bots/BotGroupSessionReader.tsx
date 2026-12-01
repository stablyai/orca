import { memo, useEffect, useMemo, useRef, useState } from 'react'
import type { RuntimeClientTarget } from '../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { useStructuredAgentSession } from '../native-chat/session/structured/use-structured-agent-session'
import {
  createBotGroupJournalIndexer,
  type indexBotGroupJournal,
  type BotGroupTurn
} from '../../../../shared/bots/bot-group'
import { botGroupMissingHistoryReason } from '../../../../shared/bots/bot-group-history-paging'
import { NATIVE_CHAT_INITIAL_LIMIT } from '../native-chat/viewport/history/native-chat-pagination'

const BOT_GROUP_OLDER_PAGE_RETRIES = 3
const BOT_GROUP_OLDER_PAGE_RETRY_BASE_MS = 500
const BOT_GROUP_FALLBACK_MAX_VISITED_ROWS = 1200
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
  const retryTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const [retryTick, setRetryTick] = useState(0)
  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
      clearTimeout(retryTimerRef.current)
      retryTimerRef.current = undefined
    }
  }, [])
  const autoPagingRef = useRef<{
    sessionId: string
    lastAttemptedSequence: number | null
    failedAttempts: number
  }>({ sessionId: turn.sessionId, lastAttemptedSequence: null, failedAttempts: 0 })
  useEffect(() => {
    if (autoPagingRef.current.sessionId !== turn.sessionId) {
      clearTimeout(retryTimerRef.current)
      retryTimerRef.current = undefined
      autoPagingRef.current = {
        sessionId: turn.sessionId,
        lastAttemptedSequence: null,
        failedAttempts: 0
      }
    }
    if (!visible || !readCurrent) {
      clearTimeout(retryTimerRef.current)
      retryTimerRef.current = undefined
      autoPagingRef.current.lastAttemptedSequence = null
      autoPagingRef.current.failedAttempts = 0
      return
    }
    const oldestSequence = controller.journalItems[0]?.sequence ?? null
    if (
      oldestSequence !== null &&
      autoPagingRef.current.lastAttemptedSequence !== null &&
      autoPagingRef.current.lastAttemptedSequence !== oldestSequence
    ) {
      autoPagingRef.current.failedAttempts = 0
    }
    if (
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
    const restoredCount = controller.journalItems.filter(
      (item) => item.body.kind !== 'status' || !item.body.providerFrame
    ).length
    if (
      reason === null ||
      controller.journalItems.length >= BOT_GROUP_FALLBACK_MAX_VISITED_ROWS ||
      (reason === 'fallback' && restoredCount >= NATIVE_CHAT_INITIAL_LIMIT)
    ) {
      return
    }
    autoPagingRef.current.lastAttemptedSequence = oldestSequence
    const requestSessionId = turn.sessionId
    void loadOlder().then((result) => {
      if (!mountedRef.current || autoPagingRef.current.sessionId !== requestSessionId) {
        return
      }
      if (result === 'superseded') {
        autoPagingRef.current.lastAttemptedSequence = null
        return
      }
      if (
        result === 'failed' &&
        autoPagingRef.current.failedAttempts < BOT_GROUP_OLDER_PAGE_RETRIES
      ) {
        const attempt = autoPagingRef.current.failedAttempts
        const delayMs = BOT_GROUP_OLDER_PAGE_RETRY_BASE_MS * 2 ** attempt
        autoPagingRef.current.failedAttempts += 1
        clearTimeout(retryTimerRef.current)
        retryTimerRef.current = setTimeout(() => {
          retryTimerRef.current = undefined
          if (!mountedRef.current || autoPagingRef.current.sessionId !== requestSessionId) {
            return
          }
          autoPagingRef.current.lastAttemptedSequence = null
          setRetryTick((tick) => tick + 1)
        }, delayMs)
      }
    })
  }, [
    visible,
    readCurrent,
    hasOlder,
    loadingOlder,
    loadOlder,
    retryTick,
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
