import { useEffect, useMemo, useRef, useState } from 'react'
import {
  classifyMissingBotGroupOperations,
  createBotGroupPagingTracker,
  EMPTY_BOT_GROUP_MISSING_OPERATIONS,
  followBotGroupPagingPosition,
  type BotGroupHistoryPagingOptions,
  type BotGroupPagingTracker
} from './bot-group-missing-operations'
import {
  findAndLoadOlderBotGroupPage,
  loadOlderBotGroupPage,
  type BotGroupOlderPageRun
} from './bot-group-older-page-run'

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
    journal,
    oldestSequence,
    holdsQueuedMessage,
    loadOlder,
    retainHistory,
    trimHistory
  } = opts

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
      journal,
      holdsQueuedMessage,
      oldestSequence
    )
  }, [visible, readCurrent, hasOlder, oldestSequence, operationIds, journal, holdsQueuedMessage])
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
    const endRun = (): void => {
      activeRunRef.current += 1
      setRetryWait(null)
      paging.inFlight = false
    }
    followBotGroupPagingPosition(paging, sessionKey, oldestSequence, {
      onNewSession: endRun,
      onNewOldest: () => setRetryWait(null)
    })
    if (!visible || !readCurrent) {
      endRun()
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
    const run: BotGroupOlderPageRun = {
      paging,
      boundaryKey,
      olderHistoryGeneration,
      loadOlder,
      isCurrent: () => activeRunRef.current === runId,
      retryAfter: (delayMs) => setRetryWait({ runId, delayMs }),
      pageAgain: () => setPagingTick((tick) => tick + 1)
    }
    if (
      paging.earlierOperation !== null ||
      missingState.admittedOnPage ||
      paging.legacyHostKey === hostKey
    ) {
      loadOlderBotGroupPage(run)
      return
    }
    findAndLoadOlderBotGroupPage(
      run,
      { target, sessionId, operationIds: missingIds, beforeSequence: oldestSequence, epoch },
      hostKey,
      () => missingKeyRef.current !== missingState.missingKey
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
