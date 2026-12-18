// Bounded best-effort expansion for merge_forward entries encountered in group topic history.
import type { Bot } from '../../shared/bot-types'
import type { LarkAppCredential } from './lark-credential-store'
import { isLarkPermissionPendingError, LarkApiError } from './lark-http-transport'
import {
  buildMergeForwardNameMap,
  clipForwardText,
  formatMergeForwardBody,
  MERGE_FORWARD_MSG_TYPE,
  selectMergeForwardChildren
} from './lark-merge-forward-format'
import type { LarkListedMessage, LarkRestClient } from './lark-rest-client'
import type { LarkStateStore } from './lark-state-store'

const HISTORY_EXPANSION_DEADLINE_MARGIN_MS = 50
export const MAX_HISTORY_MERGE_FORWARD_RETRIES = 3
const MAX_RETRY_THREADS = 500

export type MergeForwardHistoryRetryState = {
  pending: Map<string, number>
  retired: Set<string>
}

export type MergeForwardHistoryRetryInput = {
  pending?: ReadonlyMap<string, number>
  retired?: ReadonlySet<string>
}

const historyMergeForwardRetries = new Map<string, MergeForwardHistoryRetryState>()

export function getPendingLarkHistoryMergeForwardIds(
  threadKey: string
): ReadonlySet<string> | undefined {
  const pending = historyMergeForwardRetries.get(threadKey)?.pending
  return pending && pending.size > 0 ? new Set(pending.keys()) : undefined
}

export function clearLarkHistoryMergeForwardRetries(appId?: string): void {
  if (!appId) {
    historyMergeForwardRetries.clear()
    return
  }
  const prefix = `${appId}:`
  for (const key of historyMergeForwardRetries.keys()) {
    if (key.startsWith(prefix)) {
      historyMergeForwardRetries.delete(key)
    }
  }
}

function commitLarkHistoryMergeForwardRetryState(
  threadKey: string,
  incomplete: boolean,
  retryState?: MergeForwardHistoryRetryState
): void {
  if (!retryState || (!incomplete && retryState.pending.size === 0)) {
    historyMergeForwardRetries.delete(threadKey)
    return
  }
  historyMergeForwardRetries.delete(threadKey)
  historyMergeForwardRetries.set(threadKey, retryState)
  if (historyMergeForwardRetries.size > MAX_RETRY_THREADS) {
    historyMergeForwardRetries.delete(historyMergeForwardRetries.keys().next().value!)
  }
}

type ExpansionOutcome = 'ok' | 'permanent' | 'transient' | 'skipped'

function isPermanentMergeForwardError(error: unknown): boolean {
  return (
    error instanceof LarkApiError &&
    (error.httpStatus === 403 ||
      error.httpStatus === 400 ||
      error.httpStatus === 404 ||
      isLarkPermissionPendingError(error))
  )
}

function selectExpansionTargets(
  allForwards: readonly { msg: LarkListedMessage; text: string }[],
  maxCount: number,
  pending: ReadonlyMap<string, number>,
  retired: ReadonlySet<string>
): {
  targets: { msg: LarkListedMessage; text: string }[]
  newestWindow: { msg: LarkListedMessage; text: string }[]
} {
  const active = allForwards.filter((entry) => !retired.has(entry.msg.messageId))
  const newestWindow = active.slice(-maxCount)
  // Reserve slots oldest-first for previously failed forwards so newer forwards cannot starve them.
  const reserved = active.filter((entry) => pending.has(entry.msg.messageId)).slice(0, maxCount)
  const reservedIds = new Set(reserved.map((entry) => entry.msg.messageId))
  const remainingSlots = Math.max(0, maxCount - reserved.length)
  const recent =
    remainingSlots > 0
      ? active.filter((entry) => !reservedIds.has(entry.msg.messageId)).slice(-remainingSlots)
      : []
  return { targets: [...reserved, ...recent], newestWindow }
}

function buildNextRetryState(params: {
  allForwards: readonly { msg: LarkListedMessage; text: string }[]
  presentForwardIds?: ReadonlySet<string>
  targets: readonly { msg: LarkListedMessage; text: string }[]
  newestWindow: readonly { msg: LarkListedMessage; text: string }[]
  outcomes: ReadonlyMap<string, ExpansionOutcome>
  prevPending: ReadonlyMap<string, number>
  prevRetired: ReadonlySet<string>
  maxRetries: number
}): MergeForwardHistoryRetryState {
  const presentIds =
    params.presentForwardIds ?? new Set(params.allForwards.map((entry) => entry.msg.messageId))
  const nextPending = new Map<string, number>()
  const nextRetired = new Set<string>()
  for (const id of params.prevRetired) {
    if (presentIds.has(id)) {
      nextRetired.add(id)
    }
  }
  const targetIds = new Set<string>()
  for (const entry of params.targets) {
    const id = entry.msg.messageId
    targetIds.add(id)
    const outcome = params.outcomes.get(id) ?? 'transient'
    if (outcome === 'ok') {
      continue
    }
    if (outcome === 'skipped') {
      nextPending.set(id, params.prevPending.get(id) ?? 0)
      continue
    }
    if (outcome === 'permanent') {
      nextRetired.add(id)
      continue
    }
    const attempts = (params.prevPending.get(id) ?? 0) + 1
    if (attempts >= params.maxRetries) {
      nextRetired.add(id)
    } else {
      nextPending.set(id, attempts)
    }
  }
  for (const [id, attempts] of params.prevPending) {
    if (presentIds.has(id) && !targetIds.has(id) && !nextRetired.has(id)) {
      nextPending.set(id, attempts)
    }
  }
  // If reserved retries displaced a newest-window forward, defer it so watermark does not skip it.
  for (const entry of params.newestWindow) {
    const id = entry.msg.messageId
    if (!targetIds.has(id) && !nextRetired.has(id) && !nextPending.has(id)) {
      nextPending.set(id, params.prevPending.get(id) ?? 0)
    }
  }
  return { pending: nextPending, retired: nextRetired }
}

/** Expands up to `maxCount` merge_forward history entries within the remaining history deadline. */
export async function expandLarkHistoryMergeForwards(input: {
  entries: readonly { msg: LarkListedMessage; text: string }[]
  client: LarkRestClient
  app: LarkAppCredential
  bot: Bot
  stateStore: LarkStateStore
  names: ReadonlyMap<string, string>
  resolveLocalBotName?: (appId: string) => string | undefined
  maxTotalChars: number
  deadlineAt: number
  maxCount: number
  maxRetries?: number
  retryState?: MergeForwardHistoryRetryInput
  threadKey?: string
  ignoreRetryState?: boolean
  presentForwardIds?: ReadonlySet<string>
  signal?: AbortSignal
}): Promise<{
  incomplete: boolean
  retryState?: MergeForwardHistoryRetryState
  commitRetryState?: () => void
}> {
  const allForwards = input.entries.filter((entry) => entry.msg.msgType === MERGE_FORWARD_MSG_TYPE)
  const storedRetry =
    input.threadKey && !input.ignoreRetryState
      ? historyMergeForwardRetries.get(input.threadKey)
      : undefined
  const activeRetry = input.retryState ?? storedRetry
  const prevPending = activeRetry?.pending ?? new Map<string, number>()
  const prevRetired = activeRetry?.retired ?? new Set<string>()
  const maxRetries = input.maxRetries ?? MAX_HISTORY_MERGE_FORWARD_RETRIES
  const withCommit = (incomplete: boolean, retryState?: MergeForwardHistoryRetryState) => ({
    incomplete,
    ...(retryState ? { retryState } : {}),
    ...(input.threadKey
      ? {
          commitRetryState: () =>
            commitLarkHistoryMergeForwardRetryState(input.threadKey!, incomplete, retryState)
        }
      : {})
  })
  const { targets, newestWindow } = selectExpansionTargets(
    allForwards,
    input.maxCount,
    prevPending,
    prevRetired
  )
  if (targets.length === 0) {
    const retryState = buildNextRetryState({
      allForwards,
      presentForwardIds: input.presentForwardIds,
      targets,
      newestWindow,
      outcomes: new Map(),
      prevPending,
      prevRetired,
      maxRetries
    })
    return withCommit(retryState.pending.size > 0, retryState)
  }
  if (input.signal?.aborted) {
    return { incomplete: true }
  }
  const remainingMs = input.deadlineAt - Date.now() - HISTORY_EXPANSION_DEADLINE_MARGIN_MS
  if (remainingMs <= 0) {
    const retryState = buildNextRetryState({
      allForwards,
      presentForwardIds: input.presentForwardIds,
      targets,
      newestWindow,
      outcomes: new Map(targets.map((entry) => [entry.msg.messageId, 'skipped' as const])),
      prevPending,
      prevRetired,
      maxRetries
    })
    return withCommit(retryState.pending.size > 0, retryState)
  }

  let timedOut = false
  let timer: ReturnType<typeof setTimeout> | undefined
  const outcomes = new Map<string, ExpansionOutcome>()
  const budgetController = new AbortController()
  const requestSignal = input.signal
    ? AbortSignal.any([input.signal, budgetController.signal])
    : budgetController.signal
  const budget = new Promise<'timeout'>((resolve) => {
    timer = setTimeout(() => {
      timedOut = true
      budgetController.abort(
        new DOMException('History expansion deadline exceeded.', 'TimeoutError')
      )
      resolve('timeout')
    }, remainingMs)
    timer.unref?.()
  })

  const work = Promise.all(
    targets.map(async (entry) => {
      const id = entry.msg.messageId
      try {
        const items = await input.client.getMessage(id, {
          maxRateLimitRetries: 0,
          timeoutMs: remainingMs,
          signal: requestSignal
        })
        if (timedOut || requestSignal.aborted) {
          return
        }
        const children = selectMergeForwardChildren(items, id)
        if (children.length === 0) {
          outcomes.set(id, 'ok')
          return
        }
        const names = buildMergeForwardNameMap({
          app: input.app,
          bot: input.bot,
          stateStore: input.stateStore,
          children,
          extraNames: input.names
        })
        const expanded = formatMergeForwardBody({
          children,
          names,
          resolveLocalBotName: input.resolveLocalBotName,
          maxTotalChars: input.maxTotalChars
        })
        if (expanded) {
          entry.text = clipForwardText(expanded, input.maxTotalChars)
        }
        outcomes.set(id, 'ok')
      } catch (error) {
        if (!input.signal?.aborted) {
          outcomes.set(id, isPermanentMergeForwardError(error) ? 'permanent' : 'transient')
        }
      }
    })
  )
  work.catch(() => undefined)
  try {
    await Promise.race([work.then(() => 'done' as const), budget])
  } finally {
    clearTimeout(timer)
  }
  if (input.signal?.aborted) {
    return { incomplete: true }
  }
  const retryState = buildNextRetryState({
    allForwards,
    presentForwardIds: input.presentForwardIds,
    targets,
    newestWindow,
    outcomes,
    prevPending,
    prevRetired,
    maxRetries
  })
  return withCommit(retryState.pending.size > 0, retryState)
}
