// A Codex run that ended while Topo was closed may have written its final usage-limit failure
// to its thread rollout JSONL. Read that tail (no Codex process) before stale settlement.

import {
  throwIfSignalAborted,
  waitForPromiseWithSignal
} from '../../../../shared/concurrency/abort-signal-reason'
import { PrioritySemaphore } from '../../../../shared/concurrency/priority-semaphore'
import { isLegacyAgentSessionAccountHome } from '../../../../shared/agent-session/lifecycle/accounts/agent-session-account-home'
import { activeProviderContext } from '../../../../shared/agent-session/conversation-context/agent-session-provider-context'
import { AGENT_JOURNAL_THREAD_SCOPE } from '../../../../shared/agent-session/journal/agent-session-journal-types'
import {
  agentJournalTurnBody,
  readAgentJournalTurn
} from '../../../../shared/agent-session/lifecycle/records/agent-session-turn-record'
import { isStructuredAgentSessionCommandTurnId } from '../../../../shared/agent-session/view/structured-agent-session-command-turn-identity'
import { isNativeLocalLocation as supportsCodexStructuredLocation } from '../../../../shared/execution-host/execution-host'
import {
  mergeCodexRolloutRateLimits,
  readTurnEnd,
  type CodexRolloutRateLimitsSnapshot
} from '../../../../shared/agent-hook-listener/providers/codex/codex-turn-transcript'
import type { JsonRecord } from '../../../../shared/agent-hook-listener/providers/codex/codex-rollout-jsonl-format'
import type { StructuredAgentSessionGoneRun } from '../../../native-chat/agent-session-wire/host/structured-agent-session-conversation-open'
import type * as pending from '../../../native-chat/agent-session-wire/delivery/structured-agent-session-pending-gone-run-commit'
import { isPermanentJournalFailure } from '../../../native-chat/agent-session-wire/recovery/structured-agent-session-recovery-retry'
import { isRootAgentJournalItem } from '../../../../shared/agent-session/journal/agent-session-journal-producer'
import { normalizeRuntimePathForLocalPlatform } from '../../../../shared/file-access/cross-platform-path'
import { CODEX_GONE_RUN_READ_TIMEOUT_MS } from '../../../foreign-sqlite-readers/foreign-sqlite-reader-protocol'
import { readCodexGoneRunRolloutFromWorker } from '../../../foreign-sqlite-readers/foreign-sqlite-reader-spawn'
import { codexLimitProof } from './codex-limit-proof'
import {
  canonicalCodexGoneRunThreadId,
  extractCodexDatedPlainRolloutSuffix,
  localCodexGoneRunPath,
  readCodexGoneRunRolloutTail,
  isUnsupportedCodexGoneRunPath
} from './codex-gone-run-rollout'
import {
  getSystemCodexHomePath,
  resolveTopoManagedCodexHomePath
} from '../../configuration/homes/codex-home-paths'

const CATCH_UPS = new PrioritySemaphore(4)

type MatchedCodexLimitEnd = { at: number; resetsAt?: number; message?: string }

export async function proveCodexGoneRunUsageLimit(
  input: pending.StructuredAgentSessionPendingGoneRunProofInput
): Promise<pending.GoneRunUsageLimitProof> {
  const r = await scanCodexGoneRun(input, input.rootItemId, input.turnId, input.began)
  return typeof r === 'string' ? { kind: r } : codexLimitProof(input.rootItemId, input.began, r)
}

export async function catchUpCodexGoneRun(
  input: StructuredAgentSessionGoneRun
): Promise<'incomplete' | void> {
  const item = input.runningItem
  const t = readAgentJournalTurn(item?.body)
  if (!item || !isRootAgentJournalItem(item) || t?.state !== 'running') {
    return
  }
  const began = Math.max(t.requestedAt ?? 0, t.startedAt ?? 0)
  const r = await scanCodexGoneRun(input, item.itemId, t.turnId, began, input.journal)
  return r === 'unavailable' ? 'incomplete' : undefined
}

async function scanCodexGoneRun(
  input: Pick<StructuredAgentSessionGoneRun, 'record' | 'assertCurrent' | 'signal'>,
  itemId: string,
  turnId: string,
  began: number,
  journal?: StructuredAgentSessionGoneRun['journal']
): Promise<MatchedCodexLimitEnd | 'no-match' | 'unavailable'> {
  const { record } = input
  const head = activeProviderContext(record).head
  const threadId =
    head?.handle.agent === 'codex' && canonicalCodexGoneRunThreadId(head.handle.nativeId)
  const bad =
    record.provider !== 'codex' ||
    !supportsCodexStructuredLocation(record.location) ||
    !threadId ||
    isStructuredAgentSessionCommandTurnId(turnId)
  if (bad) {
    return 'no-match'
  }
  const fence = record.currentFence
  const deadline = new AbortController()
  const timer = setTimeout(() => deadline.abort(), CODEX_GONE_RUN_READ_TIMEOUT_MS)
  const signal = input.signal ? AbortSignal.any([input.signal, deadline.signal]) : deadline.signal
  const check = () => {
    throwIfSignalAborted(signal)
    input.assertCurrent?.()
    if (record.currentFence !== fence) {
      throw new Error('Codex recovery fence changed')
    }
  }
  let release: (() => void) | undefined
  try {
    check()
    release = await CATCH_UPS.acquire(0, signal)
    check()
    const hint = validatedHint(head?.codexRolloutSuffix, threadId)
    let indexed = false
    const sqliteHomeEnv = process.env.CODEX_SQLITE_HOME?.trim() || null
    for (const home of codexHomes(record)) {
      check()
      const selection = await waitForPromiseWithSignal(
        readCodexGoneRunRolloutFromWorker(home, sqliteHomeEnv, threadId),
        signal
      )
      check()
      if (selection.status === 'unavailable' || selection.status === 'unsupported') {
        return selection.status === 'unavailable' ? 'unavailable' : 'no-match'
      }
      if (selection.status === 'found') {
        indexed = true
      }
      const suffix =
        selection.status === 'found'
          ? validatedHint(selection.suffix, threadId)
          : indexed
            ? undefined
            : hint
      if (selection.status === 'found' && !suffix) {
        return 'no-match'
      }
      if (!suffix) {
        continue
      }
      const tail = await waitForPromiseWithSignal(
        readCodexGoneRunRolloutTail(home, suffix, signal),
        signal
      )
      check()
      if (tail === null) {
        continue
      }
      const matched = findMatchedUsageLimitEnd(tail, turnId, began, indexed)
      if (matched && journal) {
        await settleUsageLimitTurn(journal, fence, itemId, turnId, matched, signal, check)
      }
      return matched ?? 'no-match'
    }
    return 'no-match'
  } catch (error) {
    input.assertCurrent?.()
    if (input.assertCurrent && isPermanentJournalFailure(error)) {
      throw error
    }
    return isUnsupportedCodexGoneRunPath(error) && !signal.aborted ? 'no-match' : 'unavailable'
  } finally {
    clearTimeout(timer)
    release?.()
  }
}

function validatedHint(hint: unknown, threadId: string): string | undefined {
  return typeof hint === 'string' &&
    extractCodexDatedPlainRolloutSuffix(`sessions/${hint}`, threadId) === hint
    ? hint
    : undefined
}

function* codexHomes(record: StructuredAgentSessionGoneRun['record']): Iterable<string> {
  const launched = record.launchedAccount?.accountHome
  const seen = new Set<string>()
  for (const home of [
    launched && isLegacyAgentSessionAccountHome(launched) ? launched.path : undefined,
    isLegacyAgentSessionAccountHome(record.accountHome) ? record.accountHome.path : undefined,
    resolveTopoManagedCodexHomePath(),
    getSystemCodexHomePath()
  ]) {
    const local = home ? localCodexGoneRunPath(home) : undefined
    if (!home || !local) {
      continue
    }
    const key = normalizeRuntimePathForLocalPlatform(local, process.platform)
    if (!seen.has(key)) {
      seen.add(key)
      yield home
    }
  }
}

function parseJsonRecord(line: string): JsonRecord | null {
  try {
    const parsed: unknown = JSON.parse(line)
    return parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)
      ? // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: verified non-null non-array object
        (parsed as JsonRecord)
      : null
  } catch {
    return null
  }
}

export function findMatchedUsageLimitEnd(
  rolloutText: string,
  runningTurnId: string,
  began: number,
  allowTimestampMatch = true
): MatchedCodexLimitEnd | null {
  let rateLimits: CodexRolloutRateLimitsSnapshot | undefined
  let matched: MatchedCodexLimitEnd | null = null
  for (const line of rolloutText.split('\n')) {
    if (!line.trim()) {
      continue
    }
    const row = parseJsonRecord(line)
    if (!row) {
      continue
    }
    rateLimits = mergeCodexRolloutRateLimits(rateLimits, row)
    const payload =
      row.type === 'event_msg' &&
      row.payload &&
      typeof row.payload === 'object' &&
      !Array.isArray(row.payload)
        ? // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: verified non-null non-array object
          (row.payload as JsonRecord)
        : null
    if (payload?.type === 'task_started' || payload?.type === 'turn_started') {
      matched = null
      continue
    }
    const parsedAt = typeof row.timestamp === 'string' ? Date.parse(row.timestamp) : Number.NaN
    const at = Number.isFinite(parsedAt) ? parsedAt : undefined
    const useTime =
      payload &&
      payload.turn_id === undefined &&
      allowTimestampMatch &&
      at !== undefined &&
      began > 0 &&
      at >= began
    const end = readTurnEnd(
      useTime ? { ...row, payload: { ...payload, turn_id: runningTurnId } } : row,
      rateLimits
    )
    if (!end || end.turnId !== runningTurnId) {
      continue
    }
    matched =
      end.end === 'failed' && end.failure?.error === 'usage_limit_exceeded' && at !== undefined
        ? {
            at,
            ...(end.failure.resetsAt !== undefined ? { resetsAt: end.failure.resetsAt } : {}),
            ...(end.failure.message ? { message: end.failure.message } : {})
          }
        : null
  }
  return matched
}

async function settleUsageLimitTurn(
  journal: StructuredAgentSessionGoneRun['journal'],
  fence: number,
  itemId: string,
  turnId: string,
  matched: MatchedCodexLimitEnd,
  signal: AbortSignal,
  check: () => void
): Promise<void> {
  const item = await waitForPromiseWithSignal(journal.reads.item(itemId), signal)
  const turn = readAgentJournalTurn(item?.body)
  if (
    !item ||
    !isRootAgentJournalItem(item) ||
    turn?.state !== 'running' ||
    turn.turnId !== turnId
  ) {
    return
  }
  check()
  const hasStatus = await waitForPromiseWithSignal(
    journal.reads.terminalUsageLimitStatus(item.itemId),
    signal
  )
  const { outcome: _outcome, completedAt: _completedAt, durationMs: _durationMs, ...kept } = turn
  const completedAt = Math.max(matched.at, turn.requestedAt ?? 0, turn.startedAt ?? 0)
  const {
    settlementId,
    statusItemId: sId,
    statusBody: sBody
  } = codexLimitProof(item.itemId, completedAt, matched)
  const turnMutation = {
    kind: 'item' as const,
    itemId: item.itemId,
    body: agentJournalTurnBody({ ...kept, state: 'completed', outcome: 'failure', completedAt }),
    turnScope: AGENT_JOURNAL_THREAD_SCOPE
  }
  check()
  const turnScope = { kind: 'turn' as const, turnItemId: item.itemId }
  const st = { kind: 'item' as const, itemId: sId, body: sBody, turnScope, observedAt: completedAt }
  await journal.appendLifecycleBatch({
    settlementId,
    fence,
    mutations: hasStatus ? [turnMutation] : [st, turnMutation]
  })
}
