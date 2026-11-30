// A Claude run that ended while Orca was closed may have finished its turn in its own transcript.
// Read that file (no Claude process) before the death settlement, so a finished turn isn't cut.

import { stat } from 'node:fs/promises'
import { join } from 'node:path'
import { waitForPromiseWithSignal } from '../../../shared/concurrency/abort-signal-reason'
import { PrioritySemaphore } from '../../../shared/concurrency/priority-semaphore'
import { isLegacyAgentSessionAccountHome } from '../../../shared/agent-session/lifecycle/accounts/agent-session-account-home'
import { activeProviderContext } from '../../../shared/agent-session/conversation-context/agent-session-provider-context'
import {
  CLAUDE_STRUCTURED_HANDLE_NAMESPACE,
  claudeProviderHandleLeafUuid,
  isAgentSessionProviderHandleInNamespace
} from '../../../shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle-encoding'
import { AGENT_JOURNAL_THREAD_SCOPE } from '../../../shared/agent-session/journal/agent-session-journal-types'
import {
  agentJournalTurnBody,
  readAgentJournalTurn
} from '../../../shared/agent-session/lifecycle/records/agent-session-turn-record'
import { getClaudeProfileRouter } from '../../claude-accounts/profiles/routing/claude-profile-installed-router'
import { usableJournalHistoryOrigin } from '../../native-chat/agent-session-journal/context-epochs/journal-history-origin'
import type { StructuredAgentSessionGoneRun } from '../../native-chat/agent-session-wire/host/structured-agent-session-conversation-open'
import type { StructuredAgentSessionEventSink } from '../../native-chat/agent-session-wire/journal-ingress/structured-agent-session-event-sink'
import { restoreJournalSqlFailure } from '../../native-chat/agent-session-journal/journal-sql-failure'
import { resolveSessionFilePath } from '../../native-chat/session-file-resolver'
import { supportsClaudeStructuredLocation } from '../structured/launch/claude-structured-location-support'
import { catchUpClaudeTranscript } from './claude-transcript-catch-up'
import { CLAUDE_TRANSCRIPT_TAIL_MAX_BYTES } from './claude-transcript-tail'
import type { ClaudeTranscriptTurnEnd } from './claude-transcript-turn-end'
import { isStructuredAgentSessionCommandTurnId } from '../../native-chat/agent-session-wire/operations/structured-agent-session-command-turn'

type Journal = StructuredAgentSessionGoneRun['journal']

/** Startup opens many chats at once; each reads at most one transcript tail. */
const CATCH_UPS = new PrioritySemaphore(4)
/** Opening the chat waits on this read: past these, the death settles it as it would without. */
const SLOT_WAIT_MS = 5_000
const FIND_MS = 5_000
const IMPORT_MS = 10_000

export async function catchUpClaudeGoneRun(input: StructuredAgentSessionGoneRun): Promise<void> {
  const { record, journal } = input
  const head = activeProviderContext(record).head?.handle
  if (
    record.provider !== 'claude' ||
    !supportsClaudeStructuredLocation(record.location) ||
    !isLegacyAgentSessionAccountHome(record.accountHome) ||
    !head ||
    !isAgentSessionProviderHandleInNamespace(head, CLAUDE_STRUCTURED_HANDLE_NAMESPACE)
  ) {
    return
  }
  const release = await withTimeoutSignal(SLOT_WAIT_MS, (signal) =>
    CATCH_UPS.acquire(0, signal).catch(() => null)
  )
  if (!release) {
    input.logger.warn("reading a gone Claude run's transcript waited too long", {
      scope: 'claude-gone-run',
      sessionId: record.sessionId
    })
    return
  }
  try {
    const providerSessionId = head.nativeId
    const cwd = record.launchDirectory
    const found = await findTranscript(record, providerSessionId, cwd)
    if (!found) {
      input.logger.warn("a gone Claude run's transcript was not found", {
        scope: 'claude-gone-run',
        sessionId: record.sessionId
      })
      return
    }
    const leafUuid = claudeProviderHandleLeafUuid(head) ?? ''
    if (!leafUuid && !(await isWithinFullScanBudget(found.filePath))) {
      input.logger.warn("a gone Claude run's transcript exceeds the full-scan read budget", {
        scope: 'claude-gone-run',
        sessionId: record.sessionId
      })
      return
    }
    const origin = usableJournalHistoryOrigin(await journal.reads.historyOrigin())
    const runningItem = (await journal.reads.runningTurn())?.item
    const running = readAgentJournalTurn(runningItem?.body)
    const read: { end?: ClaudeTranscriptTurnEnd } = {}
    await catchUpClaudeTranscript({
      sessionId: record.sessionId,
      providerSessionId,
      leafUuid,
      fromFirstPrompt: !leafUuid && origin?.kind !== 'native_copy',
      claudeConfigDir: found.home,
      transcriptPath: found.filePath,
      ...(cwd ? { cwd } : {}),
      sink: atRestHistorySink(journal, record.currentFence),
      timeoutMs: IMPORT_MS,
      // A command turn (such as a compaction) ends by its own result, never by a reply's text.
      ...(runningItem && running && !isStructuredAgentSessionCommandTurnId(running.turnId)
        ? {
            runningTurn: {
              itemId: runningItem.itemId,
              ...(running.userItemId ? { userItemId: running.userItemId } : {}),
              ended: (end: ClaudeTranscriptTurnEnd) => {
                read.end = end
              }
            }
          }
        : {}),
      logger: input.logger
    })
    if (read.end && runningItem) {
      await completeRunningTurn(journal, record.currentFence, runningItem.itemId, read.end)
    }
  } finally {
    release()
  }
}

/** The run's transcript, found once: under the home it last launched in, the chat's, or another. */
async function findTranscript(
  record: StructuredAgentSessionGoneRun['record'],
  providerSessionId: string,
  cwd: string | undefined
): Promise<{ home: string; filePath: string } | null> {
  const launched = record.launchedAccount?.accountHome
  const router = getClaudeProfileRouter()
  const homes = [
    ...(launched && isLegacyAgentSessionAccountHome(launched) ? [launched.path] : []),
    ...(isLegacyAgentSessionAccountHome(record.accountHome) ? [record.accountHome.path] : []),
    ...(router ? [...router.accountHomes(), router.systemDefaultHome()] : [])
  ]
  return withTimeoutSignal(FIND_MS, async (signal) => {
    for (const home of new Set(homes)) {
      const filePath = await waitForPromiseWithSignal(
        resolveSessionFilePath(
          'claude',
          providerSessionId,
          { claudeProjectsDir: join(home, 'projects'), ...(cwd ? { cwd } : {}) },
          signal
        ).catch(() => null),
        signal
      ).catch(() => null)
      if (filePath) {
        return { home, filePath }
      }
      if (signal.aborted) {
        return null
      }
    }
    return null
  })
}

async function isWithinFullScanBudget(filePath: string): Promise<boolean> {
  const info = await withTimeoutSignal(FIND_MS, (signal) =>
    waitForPromiseWithSignal(
      stat(filePath).catch(() => null),
      signal
    ).catch(() => null)
  )
  return info !== null && info.size <= CLAUDE_TRANSCRIPT_TAIL_MAX_BYTES
}

async function withTimeoutSignal<T>(
  ms: number,
  run: (signal: AbortSignal) => Promise<T>
): Promise<T> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), ms)
  try {
    return await run(controller.signal)
  } finally {
    clearTimeout(timer)
  }
}

/** The chat's newest turn ended in Claude's transcript: it settles as finished, not cut. */
async function completeRunningTurn(
  journal: Journal,
  fence: number,
  itemId: string,
  end: ClaudeTranscriptTurnEnd
): Promise<void> {
  const running = await journal.reads.runningTurn()
  const turn = readAgentJournalTurn(running?.item.body)
  if (!running || running.item.itemId !== itemId || turn?.state !== 'running') {
    return
  }
  const { outcome: _outcome, completedAt: _completedAt, durationMs: _durationMs, ...kept } = turn
  const began = Math.max(turn.requestedAt ?? 0, turn.startedAt ?? 0)
  const completedAt = end.at === undefined ? undefined : Math.max(end.at, began)
  await journal.appendLifecycleBatch({
    settlementId: `claude-transcript-turn-end:${running.item.itemId}`,
    fence,
    mutations: [
      {
        kind: 'item',
        itemId: running.item.itemId,
        body: agentJournalTurnBody({
          ...kept,
          state: 'completed',
          outcome: 'success',
          ...(completedAt === undefined ? {} : { completedAt }),
          ...(end.durationMs === undefined ? {} : { durationMs: end.durationMs })
        }),
        turnScope: AGENT_JOURNAL_THREAD_SCOPE
      }
    ]
  })
}

/** Writes a catch-up's commits straight to a chat no agent holds; it never publishes. */
function atRestHistorySink(journal: Journal, fence: number): StructuredAgentSessionEventSink {
  let written: Promise<{ ok: true } | { ok: false; error: unknown }> = Promise.resolve({ ok: true })
  return {
    appendItem: () => {},
    appendTombstone: () => {},
    publish: () => {},
    journalHistory: () => journal,
    written: () => written,
    tryAppendTransition: (transition) => {
      const steps = transition.steps.flatMap((step) =>
        step.kind === 'settlement' ? [{ ...step, fence, ownerFence: fence }] : []
      )
      if (steps.length !== transition.steps.length) {
        return { accepted: false, reason: 'closed' }
      }
      written = written.then(async (previous) => {
        if (!previous.ok) {
          return previous
        }
        try {
          const result = await journal.appendSteps(steps, transition.beforeRun)
          transition.onResolved?.(result.outcomes, result)
          if (result.failure) {
            throw restoreJournalSqlFailure(result.failure)
          }
          return { ok: true as const }
        } catch (error) {
          return { ok: false as const, error }
        }
      })
      return { accepted: true }
    }
  }
}
