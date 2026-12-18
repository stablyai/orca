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

function isPermanentMergeForwardError(error: unknown): boolean {
  return (
    error instanceof LarkApiError &&
    (error.httpStatus === 403 ||
      error.httpStatus === 400 ||
      error.httpStatus === 404 ||
      isLarkPermissionPendingError(error))
  )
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
  signal?: AbortSignal
}): Promise<{ incomplete: boolean }> {
  const targets = input.entries
    .filter((entry) => entry.msg.msgType === MERGE_FORWARD_MSG_TYPE)
    .slice(-input.maxCount)
  if (targets.length === 0) {
    return { incomplete: false }
  }
  if (input.signal?.aborted) {
    return { incomplete: true }
  }
  const remainingMs = input.deadlineAt - Date.now() - HISTORY_EXPANSION_DEADLINE_MARGIN_MS
  if (remainingMs <= 0) {
    return { incomplete: true }
  }

  let incomplete = false
  let timedOut = false
  let timer: ReturnType<typeof setTimeout> | undefined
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
      try {
        const items = await input.client.getMessage(entry.msg.messageId, {
          maxRateLimitRetries: 0,
          timeoutMs: remainingMs,
          signal: requestSignal
        })
        if (timedOut || requestSignal.aborted) {
          return
        }
        const children = selectMergeForwardChildren(items, entry.msg.messageId)
        if (children.length === 0) {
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
      } catch (error) {
        if (!isPermanentMergeForwardError(error)) {
          incomplete = true
        }
      }
    })
  )
  work.catch(() => undefined)
  try {
    const result = await Promise.race([work.then(() => 'done' as const), budget])
    if (result === 'timeout') {
      incomplete = true
    }
  } finally {
    clearTimeout(timer)
  }
  return { incomplete }
}
