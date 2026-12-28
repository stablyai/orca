import { createHash } from 'node:crypto'
import type { CodexHistoryJournalView } from './codex-history-journal-view'
import * as helpers from './codex-history-helper-import'
import { createHistoryCatchUpBatch as createBatch } from '../../../native-chat/agent-session-wire/acquisition/structured-agent-session-history-catch-up'
import type { CodexHistoryRead } from '../../structured/threads/codex-structured-thread-history-pages'
import { codexHelperSettlement } from './codex-history-helper-view'
import { terminalHistoryStatus } from './codex-history-source-facts'

const limits = new Set(['too-large', 'history-workspace-too-large', 'history-import-full'])
export function codexHistoryTooLarge(error: unknown): boolean {
  return error instanceof Error && limits.has(error.message)
}

export function readWindow(helper: boolean, input: CodexHistoryRead) {
  const { signal, deadline } = input
  const read = {
    ...input,
    onSplit() {
      const remaining = Math.max(1, deadline - Date.now())
      read.deadline -= Math.min(helper ? 1000 : 5000, Math.ceil(remaining / 3))
      const timeout = AbortSignal.timeout(Math.max(1, read.deadline - Date.now()))
      read.signal = AbortSignal.any([signal, timeout])
    },
    check() {
      input.check()
      if (!helper && (read.signal.aborted || Date.now() >= read.deadline)) {
        throw new Error('history-import-full')
      }
    }
  }
  if (helper) {
    read.onSplit()
  }
  return read
}
type Summary = { pages: unknown[]; order: string[] }
export function helperLimit(
  threadId: string,
  view: CodexHistoryJournalView,
  warn: (reason: string, error?: unknown) => void,
  check: () => void,
  helper: helpers.CodexHistoryHelper,
  reads: helpers.RestoredHelperReplies['reads']
) {
  const { limited: previous, known, snapshots, replySlots } = view
  helper.partial = undefined
  helper.snapshots = new Set(snapshots)
  helper.runningTools = view.runningTools
  let version: string | undefined
  const coverage = createHash('sha256').update(String(known.size))
  let discovered = false
  helper.retryAfter = view.retryAfter ?? view.latestPosition?.sequence ?? 0
  const markerId = (marker: string) =>
    `${codexHelperSettlement(threadId, 'limit')}:${marker === 'unavailable' ? Date.now() : 0}:${marker}:${helper.retryAfter}`
  // Retry once immediately and once after a delay. After that, wait for a new lead.
  const next = previous === 'retry' && !helper.runningTools?.size ? 'unavailable' : 'retry'
  const retry = previous === 'unavailable' || previous === 'inactive' ? 'inactive' : next
  const record = (marker = retry, family = marker === version ? helper.pending?.() : undefined) => {
    const queue = family?.children.length ? family : undefined
    return createBatch().finish(markerId(marker), queue ? [queue] : [], undefined, queue)
  }
  const limit = {
    limited: false,
    onSummary(turn: Record<string, unknown>, first: boolean) {
      const { id, status, completedAt, completedAtMs } = turn
      if (first && terminalHistoryStatus(status)) {
        version = 'summary'
      }
      coverage.update(JSON.stringify([id, status, completedAt, completedAtMs]))
    },
    async afterDiscovery(missing: Summary, returned: Record<string, unknown>[], end: number) {
      discovered = true
      if (!missing.pages.length && !returned.length) {
        const snapshot = await helpers.restoreLatestHelperTurn(helper, missing.order, returned, end)
        check()
        if (snapshot) {
          helper.partial = `${markerId(retry)}:${encodeURIComponent(snapshot.turnId)}`
          limit.onSummary(snapshot, true)
          return
        }
        limit.limited = true
        return record(retry, helper.pending?.())
      }
      if (version) {
        version = `full-${coverage.digest('hex')}`
      }
      limit.limited = version !== undefined && previous === version
      return limit.limited ? record(version) : undefined
    },
    recover(error: unknown) {
      check()
      limit.limited = true
      if (!codexHistoryTooLarge(error)) {
        warn('helper-unavailable', error)
        // Leave uncached snapshots for the bounded parallel pass after sibling histories.
        const turnId = view.latest
        const last = turnId ? replySlots?.get(turnId) : undefined
        if (turnId && last !== undefined && !helper.inherited?.has(turnId)) {
          helper.onReplyOrder?.({ turnId, next: last + 1, positions: new Map(), reads })
        }
        return record()
      }
      if (!version) {
        throw error
      }
      warn('helper-over-limit', error)
      return record(discovered ? version : 'summary')
    }
  }
  return limit
}
