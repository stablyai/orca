import { useEffect, useMemo, useRef, useState } from 'react'
import type { BotGroupJournalLookup } from '../../../src/shared/bots/bot-group'
import {
  classifyMissingBotGroupOperations,
  createBotGroupPagingTracker,
  EMPTY_BOT_GROUP_MISSING_OPERATIONS,
  queryEarliestBotGroupEarlierOperation,
  resetBotGroupPagingTracker,
  type BotGroupPagingTracker
} from '../../../src/shared/bots/bot-group-missing-operations'
import { hasRuntimeRpcErrorCode } from '../../../src/shared/remote-runtime/rpc/runtime-rpc-error-code'
import type { EarlierOperationsResult } from '../../../src/shared/rpc-contract/structured-agent-session/structured-agent-session-send-recorded-params'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'
import { callAgentSession } from '../session/native-chat/agent-session/mobile-structured-agent-session-rpc'
import type {
  MobileStructuredLoadEarlierOptions,
  MobileStructuredOlderPageOutcome
} from '../session/native-chat/agent-session/use-mobile-structured-agent-state'

const BOT_GROUP_OLDER_PAGE_RETRIES = 3
const BOT_GROUP_OLDER_PAGE_RETRY_BASE_MS = 500

export type MobileBotGroupHistoryPagingOptions = {
  client: RpcClient
  sourceIdentity?: string
  sessionId: string
  operationIds: readonly string[]
  visible: boolean
  connected: boolean
  epoch: string | null
  readCurrent: boolean
  hasMore: boolean
  loadingEarlier: boolean
  journal: BotGroupJournalLookup
  oldestSequence: number | null
  holdsQueuedMessage: (operationId: string) => boolean
  loadEarlier: (
    options?: MobileStructuredLoadEarlierOptions
  ) => Promise<MobileStructuredOlderPageOutcome>
}

export function useMobileBotGroupHistoryPaging(opts: MobileBotGroupHistoryPagingOptions): void {
  const {
    client,
    sourceIdentity,
    sessionId,
    operationIds,
    visible,
    connected,
    epoch,
    readCurrent,
    hasMore,
    loadingEarlier,
    journal,
    oldestSequence,
    holdsQueuedMessage,
    loadEarlier
  } = opts

  const missingState = useMemo(() => {
    if (
      !visible ||
      !connected ||
      !readCurrent ||
      !hasMore ||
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
  }, [
    visible,
    connected,
    readCurrent,
    hasMore,
    oldestSequence,
    operationIds,
    journal,
    holdsQueuedMessage
  ])
  const missingIds = useMemo(
    () => (missingState.missingKey ? missingState.missingKey.split('\n') : []),
    [missingState.missingKey]
  )

  const activeRunRef = useRef(0)
  const missingKeyRef = useRef('')
  const lastClientRef = useRef<RpcClient | null>(null)
  const [pagingTick, setPagingTick] = useState(0)
  const [retryWait, setRetryWait] = useState<{ runId: number; delayMs: number } | null>(null)
  const pagingRef = useRef<BotGroupPagingTracker | null>(null)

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
    const hostKey = sourceIdentity ?? 'default'
    const sessionKey = `${hostKey}:${sessionId}:${epoch ?? ''}`
    let paging = pagingRef.current
    if (!paging) {
      paging = createBotGroupPagingTracker()
      pagingRef.current = paging
    }
    if (lastClientRef.current !== client) {
      lastClientRef.current = client
      paging.legacyHostKey = null
      activeRunRef.current += 1
      setRetryWait(null)
      resetBotGroupPagingTracker(paging, sessionKey, oldestSequence)
    } else if (paging.sessionKey !== sessionKey) {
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
    if (!visible || !connected || !readCurrent) {
      activeRunRef.current += 1
      setRetryWait(null)
      paging.inFlight = false
      return
    }
    if (
      !hasMore ||
      loadingEarlier ||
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
        ? { fromSequence: earlierOperation.sequence }
        : undefined
      void loadEarlier(bound).then(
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
    void queryEarliestBotGroupEarlierOperation({
      sessionId,
      operationIds: missingIds,
      beforeSequence: oldestSequence,
      epoch,
      isCurrent,
      query: (request) =>
        callAgentSession<EarlierOperationsResult>(client, 'agentSession.earlierOperations', request)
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
    client,
    sourceIdentity,
    sessionId,
    visible,
    connected,
    readCurrent,
    hasMore,
    loadingEarlier,
    retryWait,
    loadEarlier,
    epoch,
    oldestSequence,
    missingIds,
    missingState.missingKey,
    missingState.admittedOnPage,
    pagingTick
  ])
}
