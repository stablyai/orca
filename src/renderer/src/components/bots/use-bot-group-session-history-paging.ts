import { useEffect, useMemo, useRef, useState } from 'react'
import type {
  AgentJournalRenderItem,
  AgentJournalSubmission
} from '../../../../shared/agent-session/journal/agent-session-journal-types'
import { hasRuntimeRpcErrorCode } from '../../../../shared/remote-runtime/rpc/runtime-rpc-error-code'
import type { RuntimeClientTarget } from '../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import type { indexBotGroupJournal } from '../../../../shared/bots/bot-group'
import type { NativeChatOlderPageResult } from '../native-chat/viewport/history/native-chat-pagination'
import {
  classifyMissingBotGroupOperations,
  createBotGroupPagingTracker,
  queryEarliestEarlierOperation,
  resetBotGroupPagingTracker,
  type BotGroupPagingTracker
} from './bot-group-missing-operations'

const BOT_GROUP_OLDER_PAGE_RETRIES = 3
const BOT_GROUP_OLDER_PAGE_RETRY_BASE_MS = 500
/** Cap legacy fallback paging when an older host lacks `agentSession.earlierOperations`. */
const BOT_GROUP_LEGACY_FALLBACK_PAGES = 4

type BotGroupHistoryPagingOptions = {
  target: RuntimeClientTarget
  sessionId: string
  operationIds: readonly string[]
  visible: boolean
  epoch: string | null
  readCurrent: boolean
  hasOlder: boolean
  loadingOlder: boolean
  olderHistoryGeneration: number
  journalItems: readonly AgentJournalRenderItem[]
  submissions: readonly AgentJournalSubmission[]
  groupTurnItems: ReturnType<typeof indexBotGroupJournal>
  holdsQueuedMessage: (operationId: string) => boolean
  loadOlder: () => Promise<NativeChatOlderPageResult>
  retainHistory: () => () => void
  trimHistory: () => void
}

export function useBotGroupSessionHistoryPaging(opts: BotGroupHistoryPagingOptions): void {
  const {
    target,
    sessionId,
    operationIds,
    visible,
    epoch,
    readCurrent,
    hasOlder,
    loadingOlder,
    olderHistoryGeneration,
    journalItems,
    submissions,
    groupTurnItems,
    holdsQueuedMessage,
    loadOlder,
    retainHistory,
    trimHistory
  } = opts
  const oldestSequence = journalItems[0]?.sequence ?? null

  useEffect(() => {
    if (!visible) {
      return
    }
    const release = retainHistory()
    return () => {
      release()
      trimHistory()
    }
  }, [visible, retainHistory, trimHistory])

  const missingState = useMemo(
    () =>
      classifyMissingBotGroupOperations(
        operationIds,
        journalItems,
        submissions,
        groupTurnItems,
        holdsQueuedMessage,
        oldestSequence
      ),
    [operationIds, journalItems, submissions, groupTurnItems, holdsQueuedMessage, oldestSequence]
  )
  const missingIds = useMemo(
    () => (missingState.missingKey ? missingState.missingKey.split('\n') : []),
    [missingState.missingKey]
  )

  const activeRunRef = useRef(0)
  const missingKeyRef = useRef('')
  const [pagingTick, setPagingTick] = useState(0)
  const [retryWait, setRetryWait] = useState<{ runId: number; delayMs: number } | null>(null)
  const pagingRef = useRef<BotGroupPagingTracker | null>(null)

  // Dedicated retry timer effect so unmount, hide, or session change always clears the timer.
  useEffect(() => {
    if (!retryWait) {
      return
    }
    const timer = setTimeout(() => {
      setRetryWait((current) => (current === retryWait ? null : current))
      if (activeRunRef.current === retryWait.runId) {
        setPagingTick((tick) => tick + 1)
      }
    }, retryWait.delayMs)
    return () => clearTimeout(timer)
  }, [retryWait])

  useEffect(
    () => () => {
      activeRunRef.current += 1
      if (pagingRef.current) {
        pagingRef.current.inFlight = false
      }
    },
    []
  )

  useEffect(() => {
    missingKeyRef.current = missingState.missingKey
    const hostKey = target.kind === 'environment' ? target.environmentId : 'local'
    const sessionKey = `${hostKey}:${sessionId}:${epoch ?? ''}:${olderHistoryGeneration}`
    let paging = pagingRef.current
    if (!paging) {
      paging = createBotGroupPagingTracker()
      pagingRef.current = paging
    }
    if (paging.sessionKey !== sessionKey) {
      activeRunRef.current += 1
      setRetryWait(null)
      resetBotGroupPagingTracker(paging, sessionKey, oldestSequence)
    }
    if (paging.lastOldestSequence !== oldestSequence) {
      setRetryWait(null)
      paging.lastOldestSequence = oldestSequence
      paging.failedAttempts = 0
      paging.settledKey = null
    }
    if (
      paging.targetSequence !== null &&
      oldestSequence !== null &&
      oldestSequence <= paging.targetSequence
    ) {
      paging.targetSequence = null
    }
    if (!visible || !readCurrent) {
      activeRunRef.current += 1
      setRetryWait(null)
      paging.inFlight = false
      return
    }
    if (
      !hasOlder ||
      loadingOlder ||
      paging.inFlight ||
      retryWait !== null ||
      oldestSequence === null ||
      missingIds.length === 0
    ) {
      return
    }
    const boundaryKey = `${oldestSequence}:${missingState.missingKey}`
    if (paging.settledKey === boundaryKey) {
      return
    }

    const runId = ++activeRunRef.current
    const isCurrent = (): boolean => activeRunRef.current === runId

    const scheduleFailureRetry = (): void => {
      if (!isCurrent()) {
        return
      }
      paging.failedAttempts += 1
      if (paging.failedAttempts > BOT_GROUP_OLDER_PAGE_RETRIES) {
        paging.settledKey = boundaryKey
        return
      }
      setRetryWait({
        runId,
        delayMs: BOT_GROUP_OLDER_PAGE_RETRY_BASE_MS * 2 ** (paging.failedAttempts - 1)
      })
    }

    const runLoadOlder = (): void => {
      paging.inFlight = true
      void loadOlder().then(
        (result) => {
          if (!isCurrent()) {
            return
          }
          paging.inFlight = false
          if (result === 'applied') {
            paging.failedAttempts = 0
            setPagingTick((tick) => tick + 1)
            return
          }
          if (result === 'superseded') {
            return
          }
          if (result === 'failed') {
            scheduleFailureRetry()
            return
          }
          paging.targetSequence = null
          paging.settledKey = boundaryKey
        },
        () => {
          if (!isCurrent()) {
            return
          }
          paging.inFlight = false
          scheduleFailureRetry()
        }
      )
    }

    const startedMissingKey = missingState.missingKey
    const tryLegacyFallback = (): void => {
      if (
        (missingState.missingPrecedesLoaded || !missingState.hasTurnRows) &&
        paging.legacyPages < BOT_GROUP_LEGACY_FALLBACK_PAGES
      ) {
        paging.legacyPages += 1
        runLoadOlder()
      } else if (missingKeyRef.current !== startedMissingKey) {
        setPagingTick((tick) => tick + 1)
      } else {
        paging.settledKey = boundaryKey
      }
    }

    if (
      (paging.targetSequence !== null && oldestSequence > paging.targetSequence) ||
      missingState.admittedOnPage
    ) {
      runLoadOlder()
      return
    }
    if (paging.legacyHostKey === hostKey) {
      tryLegacyFallback()
      return
    }

    paging.inFlight = true
    void queryEarliestEarlierOperation({
      target,
      sessionId,
      operationIds: missingIds,
      beforeSequence: oldestSequence,
      epoch,
      isCurrent
    }).then(
      (earliestSequence) => {
        if (!isCurrent()) {
          return
        }
        paging.inFlight = false
        if (earliestSequence !== null && earliestSequence < oldestSequence) {
          paging.failedAttempts = 0
          paging.targetSequence = earliestSequence
          runLoadOlder()
        } else if (missingKeyRef.current !== startedMissingKey) {
          paging.targetSequence = null
          setPagingTick((tick) => tick + 1)
        } else {
          paging.targetSequence = null
          paging.settledKey = boundaryKey
        }
      },
      (error: unknown) => {
        if (!isCurrent()) {
          return
        }
        paging.inFlight = false
        if (hasRuntimeRpcErrorCode(error, 'method_not_found')) {
          paging.legacyHostKey = hostKey
          tryLegacyFallback()
          return
        }
        scheduleFailureRetry()
      }
    )
  }, [
    visible,
    readCurrent,
    hasOlder,
    loadingOlder,
    retryWait,
    loadOlder,
    epoch,
    olderHistoryGeneration,
    oldestSequence,
    missingIds,
    missingState.missingKey,
    missingState.admittedOnPage,
    missingState.missingPrecedesLoaded,
    missingState.hasTurnRows,
    target,
    sessionId,
    pagingTick
  ])
}
