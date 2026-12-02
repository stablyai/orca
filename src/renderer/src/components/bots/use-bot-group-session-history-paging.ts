import { useEffect, useMemo, useRef, useState } from 'react'
import { hasRuntimeRpcErrorCode } from '../../../../shared/remote-runtime/rpc/runtime-rpc-error-code'
import {
  classifyMissingBotGroupOperations,
  createBotGroupPagingTracker,
  EMPTY_BOT_GROUP_MISSING_OPERATIONS,
  queryEarliestEarlierOperation,
  resetBotGroupPagingTracker,
  type BotGroupHistoryPagingOptions,
  type BotGroupPagingTracker
} from './bot-group-missing-operations'

const BOT_GROUP_OLDER_PAGE_RETRIES = 3
const BOT_GROUP_OLDER_PAGE_RETRY_BASE_MS = 500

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
    turnAnchors,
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

  const missingState = useMemo(() => {
    if (
      !visible ||
      !readCurrent ||
      !hasOlder ||
      oldestSequence === null ||
      operationIds.length === 0
    ) {
      return EMPTY_BOT_GROUP_MISSING_OPERATIONS
    }
    return classifyMissingBotGroupOperations(
      operationIds,
      journalItems,
      submissions,
      turnAnchors,
      holdsQueuedMessage,
      oldestSequence
    )
  }, [
    visible,
    readCurrent,
    hasOlder,
    oldestSequence,
    operationIds,
    journalItems,
    submissions,
    turnAnchors,
    holdsQueuedMessage
  ])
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
      paging.earlierOperation !== null &&
      oldestSequence !== null &&
      oldestSequence <= paging.earlierOperation.sequence
    ) {
      paging.earlierOperation = null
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
      const earlierOperation = paging.earlierOperation
      const bound = earlierOperation?.supportsFromSequence
        ? { fromSequence: earlierOperation.sequence, generation: olderHistoryGeneration }
        : undefined
      void loadOlder(bound).then(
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
          paging.earlierOperation = null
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

    if (
      paging.earlierOperation !== null ||
      missingState.admittedOnPage ||
      paging.legacyHostKey === hostKey
    ) {
      runLoadOlder()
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
      (earlierOperation) => {
        if (!isCurrent()) {
          return
        }
        paging.inFlight = false
        if (earlierOperation !== null) {
          paging.failedAttempts = 0
          paging.earlierOperation = earlierOperation
          runLoadOlder()
        } else if (missingKeyRef.current !== startedMissingKey) {
          paging.earlierOperation = null
          setPagingTick((tick) => tick + 1)
        } else {
          paging.earlierOperation = null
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
          runLoadOlder()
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
    target,
    sessionId,
    pagingTick
  ])
}
