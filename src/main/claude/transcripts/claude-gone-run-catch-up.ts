// A Claude run that ended while Orca was closed may have finished its turn in its own transcript.
// Read that file (no Claude process) before the death settlement, so a finished turn isn't cut.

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
import type { StructuredAgentSessionGoneRun } from '../../native-chat/agent-session-wire/host/structured-agent-session-conversation-open'
import { createAtRestHistorySink } from '../../native-chat/agent-session-wire/acquisition/structured-agent-session-at-rest-history-sink'
import { resolveSessionFilePath } from '../../native-chat/session-file-resolver'
import { supportsClaudeStructuredLocation } from '../structured/launch/claude-structured-location-support'
import { isPermanentJournalFailure } from '../../native-chat/agent-session-wire/recovery/structured-agent-session-recovery-retry'
import { catchUpClaudeTranscript } from './claude-transcript-catch-up'
import type { ClaudeTranscriptTurnEnd } from './claude-transcript-turn-end'
import { isStructuredAgentSessionCommandTurnId } from '../../../shared/agent-session/view/structured-agent-session-command-turn-identity'

type Journal = StructuredAgentSessionGoneRun['journal']

/** Startup opens many chats at once; each reads at most one transcript tail. */
const CATCH_UPS = new PrioritySemaphore(4)
/** Opening the chat waits on this read: past these, the death settles it as it would without. */
const SLOT_WAIT_MS = 5_000
const FIND_MS = 5_000
const IMPORT_MS = 10_000

export async function catchUpClaudeGoneRun(
  input: StructuredAgentSessionGoneRun
): Promise<'incomplete' | void> {
  const { record, journal, signal, assertCurrent } = input
  const head = activeProviderContext(record).head?.handle
  const leafUuid = head ? claudeProviderHandleLeafUuid(head) : undefined
  if (
    record.provider !== 'claude' ||
    !supportsClaudeStructuredLocation(record.location) ||
    !isLegacyAgentSessionAccountHome(record.accountHome) ||
    !head ||
    !isAgentSessionProviderHandleInNamespace(head, CLAUDE_STRUCTURED_HANDLE_NAMESPACE) ||
    !leafUuid
  ) {
    return
  }
  const runningItem = (await journal.reads.runningTurn())?.item
  const running = readAgentJournalTurn(runningItem?.body)
  if (running && isStructuredAgentSessionCommandTurnId(running.turnId)) {
    return
  }
  const release = await withTimeoutSignal(SLOT_WAIT_MS, signal, (waitSignal) =>
    CATCH_UPS.acquire(0, waitSignal)
  ).catch(() => null)
  if (!release) {
    input.logger.warn("reading a gone Claude run's transcript waited too long", {
      scope: 'claude-gone-run',
      sessionId: record.sessionId
    })
    return 'incomplete'
  }
  try {
    const providerSessionId = head.nativeId
    const cwd = record.launchDirectory
    const found = await findTranscript(record, providerSessionId, cwd, signal)
    assertCurrent?.()
    if (!found) {
      return
    }
    const read: { end?: ClaudeTranscriptTurnEnd } = {}
    let declined = false
    const caughtUp = await catchUpClaudeTranscript({
      sessionId: record.sessionId,
      providerSessionId,
      leafUuid,
      claudeConfigDir: found.home,
      transcriptPath: found.filePath,
      ...(cwd ? { cwd } : {}),
      sink: createAtRestHistorySink(journal, record.currentFence),
      timeoutMs: IMPORT_MS,
      assertCurrent,
      signal,
      rethrowError: assertCurrent && isPermanentJournalFailure,
      onDeterministicDecline: () => {
        declined = true
      },
      // A command turn (such as a compaction) ends by its own result, never by a reply's text.
      ...(runningItem && running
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
    if (!caughtUp) {
      return declined ? undefined : 'incomplete'
    }
    if (read.end && runningItem) {
      await completeRunningTurn(journal, record.currentFence, runningItem.itemId, read.end, () => {
        assertCurrent?.()
        signal?.throwIfAborted()
      })
    }
  } finally {
    release()
  }
}

/** The run's transcript, found once: under the home it last launched in, the chat's, or another. */
async function findTranscript(
  record: StructuredAgentSessionGoneRun['record'],
  providerSessionId: string,
  cwd: string | undefined,
  parentSignal?: AbortSignal
): Promise<{ home: string; filePath: string } | null> {
  const launched = record.launchedAccount?.accountHome
  const router = getClaudeProfileRouter()
  const known = new Set([
    ...(launched && isLegacyAgentSessionAccountHome(launched) ? [launched.path] : []),
    ...(isLegacyAgentSessionAccountHome(record.accountHome) ? [record.accountHome.path] : []),
    ...(router ? [router.systemDefaultHome()] : [])
  ])
  return withTimeoutSignal(FIND_MS, parentSignal, async (signal) => {
    const probe = (home: string) =>
      waitForPromiseWithSignal(
        resolveSessionFilePath(
          'claude',
          providerSessionId,
          { claudeProjectsDir: join(home, 'projects'), cwd, strictErrors: true },
          signal
        ),
        signal
      )

    for (const home of known) {
      const filePath = await probe(home)
      signal.throwIfAborted()
      if (filePath) {
        return { home, filePath }
      }
    }
    if (!router) {
      return null
    }
    const fallbacks = await waitForPromiseWithSignal(
      router.accountHomesAsync({ strictErrors: true }),
      signal
    )
    for (const home of new Set(fallbacks)) {
      if (known.has(home)) {
        continue
      }
      const filePath = await probe(home)
      signal.throwIfAborted()
      if (filePath) {
        return { home, filePath }
      }
    }
    return null
  })
}

async function withTimeoutSignal<T>(
  ms: number,
  parent: AbortSignal | undefined,
  run: (signal: AbortSignal) => Promise<T>
): Promise<T> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), ms)
  try {
    return await run(parent ? AbortSignal.any([controller.signal, parent]) : controller.signal)
  } finally {
    clearTimeout(timer)
  }
}

/** The chat's newest turn ended in Claude's transcript: it settles as finished, not cut. */
async function completeRunningTurn(
  journal: Journal,
  fence: number,
  itemId: string,
  end: ClaudeTranscriptTurnEnd,
  assertCurrent: () => void
): Promise<void> {
  // Catch-up may have imported later turns after this one ended, so read the running turn by id.
  const item = await journal.reads.item(itemId)
  const turn = readAgentJournalTurn(item?.body)
  if (!item || turn?.state !== 'running') {
    return
  }
  if (end.outcome === 'failure' && !(await journal.reads.terminalUsageLimitStatus(item.itemId))) {
    return
  }
  const { outcome: _outcome, completedAt: _completedAt, durationMs: _durationMs, ...kept } = turn
  const began = Math.max(turn.requestedAt ?? 0, turn.startedAt ?? 0)
  const completedAt = end.at === undefined ? undefined : Math.max(end.at, began)
  assertCurrent()
  await journal.appendLifecycleBatch({
    settlementId: `claude-transcript-turn-end:${item.itemId}`,
    fence,
    mutations: [
      {
        kind: 'item',
        itemId: item.itemId,
        body: agentJournalTurnBody({
          ...kept,
          state: 'completed',
          outcome: end.outcome ?? 'success',
          ...(completedAt === undefined ? {} : { completedAt }),
          ...(end.durationMs === undefined ? {} : { durationMs: end.durationMs })
        }),
        turnScope: AGENT_JOURNAL_THREAD_SCOPE
      }
    ]
  })
}
