// One run that pages a bot group's history back towards its missing operations.
import { HOSTS_BEFORE, isMethodMissing } from '#shared/older-versions/hosts-before'
import type { StructuredAgentSessionLoadOlder } from '@/runtime/native-chat/session-read/structured-agent-session-read-owner-contract'
import {
  queryEarliestEarlierOperation,
  type BotGroupPagingTracker
} from './bot-group-missing-operations'

const BOT_GROUP_OLDER_PAGE_RETRIES = 3
const BOT_GROUP_OLDER_PAGE_RETRY_BASE_MS = 500

export type BotGroupOlderPageRun = {
  paging: BotGroupPagingTracker
  /** The oldest loaded row and what is missing above it; a settled boundary is not tried again. */
  boundaryKey: string
  olderHistoryGeneration: number
  loadOlder: StructuredAgentSessionLoadOlder
  isCurrent: () => boolean
  retryAfter: (delayMs: number) => void
  pageAgain: () => void
}

export function loadOlderBotGroupPage(run: BotGroupOlderPageRun): void {
  const { paging, boundaryKey, olderHistoryGeneration, loadOlder, isCurrent, pageAgain } = run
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
        pageAgain()
      } else if (result === 'failed') {
        retryOrSettle(run)
      } else if (result !== 'superseded') {
        paging.earlierOperation = null
        paging.settledKey = boundaryKey
      }
    },
    () => {
      if (!isCurrent()) {
        return
      }
      paging.inFlight = false
      retryOrSettle(run)
    }
  )
}

/** Asks the host where the earliest missing operation is, then loads the page back to it. */
export function findAndLoadOlderBotGroupPage(
  run: BotGroupOlderPageRun,
  query: Omit<Parameters<typeof queryEarliestEarlierOperation>[0], 'isCurrent'>,
  hostKey: string,
  missingChanged: () => boolean
): void {
  const { paging, boundaryKey, isCurrent, pageAgain } = run
  paging.inFlight = true
  void queryEarliestEarlierOperation({ ...query, isCurrent }).then(
    (earlierOperation) => {
      if (!isCurrent()) {
        return
      }
      paging.inFlight = false
      paging.earlierOperation = earlierOperation
      if (earlierOperation !== null) {
        paging.failedAttempts = 0
        loadOlderBotGroupPage(run)
      } else if (missingChanged()) {
        pageAgain()
      } else {
        paging.settledKey = boundaryKey
      }
    },
    (error: unknown) => {
      if (!isCurrent()) {
        return
      }
      paging.inFlight = false
      if (isMethodMissing(error, HOSTS_BEFORE.v1_4_287)) {
        paging.legacyHostKey = hostKey
        loadOlderBotGroupPage(run)
        return
      }
      retryOrSettle(run)
    }
  )
}

function retryOrSettle({ paging, boundaryKey, isCurrent, retryAfter }: BotGroupOlderPageRun): void {
  if (!isCurrent()) {
    return
  }
  paging.failedAttempts += 1
  if (paging.failedAttempts > BOT_GROUP_OLDER_PAGE_RETRIES) {
    paging.settledKey = boundaryKey
    return
  }
  retryAfter(BOT_GROUP_OLDER_PAGE_RETRY_BASE_MS * 2 ** (paging.failedAttempts - 1))
}
