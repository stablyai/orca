// A Codex run that ended while Orca was closed may have written its final usage-limit failure
// to its thread rollout JSONL. Read that tail (no Codex process) before stale settlement.

import { open } from 'node:fs/promises'
import { join } from 'node:path'
import { waitForPromiseWithSignal } from '../../../../shared/concurrency/abort-signal-reason'
import { PrioritySemaphore } from '../../../../shared/concurrency/priority-semaphore'
import { isLegacyAgentSessionAccountHome } from '../../../../shared/agent-session/lifecycle/accounts/agent-session-account-home'
import { activeProviderContext } from '../../../../shared/agent-session/conversation-context/agent-session-provider-context'
import { AGENT_JOURNAL_THREAD_SCOPE } from '../../../../shared/agent-session/journal/agent-session-journal-types'
import {
  agentJournalTurnBody,
  readAgentJournalTurn
} from '../../../../shared/agent-session/lifecycle/records/agent-session-turn-record'
import {
  agentSessionFailureFact,
  providerDiagnostic
} from '../../../../shared/agent-session/failures/agent-session-failure'
import { agentSessionFailureWords } from '../../../../shared/agent-session/failures/agent-session-failure-words'
import { nativeChatUsageLimitOfRow } from '../../../../shared/native-chat/transcript/continuation/native-chat-usage-limit-cut'
import { isStructuredAgentSessionCommandTurnId } from '../../../../shared/agent-session/view/structured-agent-session-command-turn-identity'
import { isNativeLocalLocation as supportsCodexStructuredLocation } from '../../../../shared/execution-host/execution-host'
import {
  mergeCodexRolloutRateLimits,
  readTurnEnd,
  type CodexRolloutRateLimitsSnapshot
} from '../../../../shared/agent-hook-listener/providers/codex/codex-turn-transcript'
import type { JsonRecord } from '../../../../shared/agent-hook-listener/providers/codex/codex-rollout-jsonl-format'
import type { StructuredAgentSessionGoneRun } from '../../../native-chat/agent-session-wire/host/structured-agent-session-conversation-open'
import { resolveSessionFilePath } from '../../../native-chat/session-file-resolver'
import {
  getSystemCodexHomePath,
  resolveOrcaManagedCodexHomePath
} from '../../configuration/homes/codex-home-paths'

const CATCH_UPS = new PrioritySemaphore(4)
const SLOT_WAIT_MS = 5_000
const FIND_MS = 5_000
const READ_MS = 5_000
const MAX_TAIL_BYTES = 256 * 1024

type MatchedCodexLimitEnd = { at: number; resetsAt?: number; message?: string }

export async function catchUpCodexGoneRun(
  input: StructuredAgentSessionGoneRun
): Promise<'incomplete' | void> {
  const { record, journal } = input
  const head = activeProviderContext(record).head?.handle
  if (
    record.provider !== 'codex' ||
    !supportsCodexStructuredLocation(record.location) ||
    head?.agent !== 'codex' ||
    !head.nativeId
  ) {
    return
  }
  const runningItem = (await journal.reads.runningTurn({ root: true }))?.item
  const running = readAgentJournalTurn(runningItem?.body)
  if (!runningItem || !running || isStructuredAgentSessionCommandTurnId(running.turnId)) {
    return
  }
  const release = await withTimeoutSignal(SLOT_WAIT_MS, (signal) =>
    CATCH_UPS.acquire(0, signal).catch(() => null)
  )
  if (!release) {
    return 'incomplete'
  }
  try {
    const found = await findRollout(record, head.nativeId)
    if (found.status !== 'found') {
      return found.status === 'incomplete' ? 'incomplete' : undefined
    }
    const text = await readTailUtf8(found.filePath)
    if (text === null) {
      return 'incomplete'
    }
    const matched = findMatchedUsageLimitEnd(
      text,
      running.turnId,
      Math.max(running.requestedAt ?? 0, running.startedAt ?? 0)
    )
    if (matched) {
      await settleUsageLimitTurn(journal, record.currentFence, runningItem.itemId, matched)
    }
  } finally {
    release()
  }
}

async function findRollout(
  record: StructuredAgentSessionGoneRun['record'],
  threadId: string
): Promise<{ status: 'found'; filePath: string } | { status: 'missing' | 'incomplete' }> {
  const launched = record.launchedAccount?.accountHome
  const homes = new Set<string>([
    ...(launched && isLegacyAgentSessionAccountHome(launched) ? [launched.path] : []),
    ...(isLegacyAgentSessionAccountHome(record.accountHome) ? [record.accountHome.path] : []),
    resolveOrcaManagedCodexHomePath(),
    getSystemCodexHomePath()
  ])
  return withTimeoutSignal(FIND_MS, async (signal) => {
    for (const codexHome of homes) {
      let failed = false
      const filePath = await waitForPromiseWithSignal(
        resolveSessionFilePath(
          'codex',
          threadId,
          { codexSessionsDirs: [join(codexHome, 'sessions')] },
          signal
        ),
        signal
      ).catch(() => {
        failed = true
        return null
      })
      if (filePath) {
        return { status: 'found', filePath }
      }
      if (signal.aborted || failed) {
        return { status: 'incomplete' }
      }
    }
    return { status: 'missing' }
  })
}

async function readTailUtf8(filePath: string): Promise<string | null> {
  return withTimeoutSignal(READ_MS, async (signal) => {
    const opening = open(filePath, 'r')
    const handle = await waitForPromiseWithSignal(opening, signal).catch(() => {
      void opening.then(
        (h) => h.close().catch(() => {}),
        () => {}
      )
      return null
    })
    if (!handle) {
      return null
    }
    try {
      const stats = await waitForPromiseWithSignal(handle.stat(), signal).catch(() => null)
      if (!stats || signal.aborted) {
        return null
      }
      const length = Math.min(stats.size, MAX_TAIL_BYTES)
      const offset = Math.max(0, stats.size - length)
      const buffer = Buffer.allocUnsafe(length)
      const { bytesRead } = await waitForPromiseWithSignal(
        handle.read(buffer, 0, length, offset),
        signal
      )
      const raw = buffer.subarray(0, bytesRead).toString('utf8')
      if (offset === 0) {
        return raw
      }
      const firstNewline = raw.indexOf('\n')
      return firstNewline === -1 ? '' : raw.slice(firstNewline + 1)
    } catch {
      return null
    } finally {
      if (signal.aborted) {
        void handle.close().catch(() => {})
      } else {
        await handle.close().catch(() => {})
      }
    }
  })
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
  began: number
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
    const end = readTurnEnd(row, rateLimits)
    if (!end) {
      continue
    }
    const parsedAt = typeof row.timestamp === 'string' ? Date.parse(row.timestamp) : Number.NaN
    const at = Number.isFinite(parsedAt) ? parsedAt : undefined
    const matchesTurn =
      end.turnId && runningTurnId
        ? end.turnId === runningTurnId
        : at !== undefined && began > 0 && at >= began
    if (!matchesTurn) {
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
  matched: MatchedCodexLimitEnd
): Promise<void> {
  const item = await journal.reads.item(itemId)
  const turn = readAgentJournalTurn(item?.body)
  if (!item || turn?.state !== 'running') {
    return
  }
  const tail = await journal.history({ direction: 'tail', limit: 32 })
  const hasStatus =
    tail.result.ok &&
    tail.result.page.items.some(
      (row) =>
        row.turnScope?.kind === 'turn' &&
        row.turnScope.turnItemId === item.itemId &&
        nativeChatUsageLimitOfRow(row) !== null
    )
  const { outcome: _outcome, completedAt: _completedAt, durationMs: _durationMs, ...kept } = turn
  const completedAt = Math.max(matched.at, turn.requestedAt ?? 0, turn.startedAt ?? 0)
  const failure = agentSessionFailureFact('usageLimitReached', {
    ...(matched.resetsAt !== undefined ? { usageLimit: { resetsAt: matched.resetsAt } } : {}),
    ...(matched.message ? { detail: providerDiagnostic(matched.message, 'person') } : {})
  })
  const turnMutation = {
    kind: 'item' as const,
    itemId: item.itemId,
    body: agentJournalTurnBody({ ...kept, state: 'completed', outcome: 'failure', completedAt }),
    turnScope: AGENT_JOURNAL_THREAD_SCOPE
  }
  await journal.appendLifecycleBatch({
    settlementId: `codex-rollout-turn-end:${item.itemId}`,
    fence,
    mutations: hasStatus
      ? [turnMutation]
      : [
          {
            kind: 'item',
            itemId: `codex-rollout-usage-limit:${item.itemId}`,
            body: {
              kind: 'status',
              tone: 'warning',
              ...agentSessionFailureWords(failure, { agentName: 'Codex', surface: 'row' })
            },
            turnScope: { kind: 'turn', turnItemId: item.itemId },
            observedAt: completedAt
          },
          turnMutation
        ]
  })
}

async function withTimeoutSignal<T>(ms: number, run: (signal: AbortSignal) => Promise<T>) {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), ms)
  try {
    return await run(controller.signal)
  } finally {
    clearTimeout(timer)
  }
}
