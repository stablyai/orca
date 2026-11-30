// A Claude run that ended while Orca was closed may have finished its turn in its own transcript.
// Read that file (no Claude process) before the death settlement, so a finished turn isn't cut.

import { join } from 'node:path'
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
import type { StructuredAgentSessionLogger } from '../../native-chat/agent-session-wire/host/structured-agent-session-logger'
import { restoreJournalSqlFailure } from '../../native-chat/agent-session-journal/journal-sql-failure'
import { resolveSessionFilePath } from '../../native-chat/session-file-resolver'
import { supportsClaudeStructuredLocation } from '../structured/launch/claude-structured-location-support'
import { catchUpClaudeTranscript } from './claude-transcript-catch-up'
import { createClaudeTranscriptTurnEnd } from './claude-transcript-turn-end'

type Journal = StructuredAgentSessionGoneRun['journal']

/** Startup opens many chats at once; each reads at most one transcript tail. */
const CATCH_UPS = new PrioritySemaphore(4)

export async function catchUpClaudeGoneRun(
  input: StructuredAgentSessionGoneRun & { logger?: StructuredAgentSessionLogger }
): Promise<void> {
  const { record, journal } = input
  const home = record.accountHome
  const head = activeProviderContext(record).head?.handle
  if (
    record.provider !== 'claude' ||
    !supportsClaudeStructuredLocation(record.location) ||
    !isLegacyAgentSessionAccountHome(home) ||
    !head ||
    !isAgentSessionProviderHandleInNamespace(head, CLAUDE_STRUCTURED_HANDLE_NAMESPACE)
  ) {
    return
  }
  const release = await CATCH_UPS.acquire(0)
  try {
    const providerSessionId = head.nativeId
    const claudeConfigDir = await transcriptHome(providerSessionId, home.path)
    if (!claudeConfigDir) {
      return
    }
    const leafUuid = claudeProviderHandleLeafUuid(head) ?? ''
    const origin = usableJournalHistoryOrigin(await journal.reads.historyOrigin())
    const turnEnd = createClaudeTranscriptTurnEnd()
    const caughtUp = await catchUpClaudeTranscript({
      sessionId: record.sessionId,
      providerSessionId,
      leafUuid,
      fromFirstPrompt: !leafUuid && origin?.kind !== 'native_copy',
      claudeConfigDir,
      sink: atRestHistorySink(journal, record.currentFence),
      observeRow: turnEnd.observe,
      ...(input.logger ? { logger: input.logger } : {})
    })
    const end = turnEnd.ended()
    // Only a whole import may end the turn: a reply cut short by the caps stays the death's to settle.
    if (caughtUp && end) {
      await completeRunningTurn(journal, record.currentFence, end)
    }
  } finally {
    release()
  }
}

/** The account home holding the run's transcript: the chat's own, or one it last ran under. */
async function transcriptHome(providerSessionId: string, home: string): Promise<string | null> {
  const router = getClaudeProfileRouter()
  const homes = [home, ...(router ? [...router.accountHomes(), router.systemDefaultHome()] : [])]
  for (const dir of new Set(homes)) {
    const found = await resolveSessionFilePath('claude', providerSessionId, {
      claudeProjectsDir: join(dir, 'projects')
    }).catch(() => null)
    if (found) {
      return dir
    }
  }
  return null
}

/** The chat's newest turn ended in Claude's transcript: it settles as finished, not cut. */
async function completeRunningTurn(
  journal: Journal,
  fence: number,
  end: { at?: number; durationMs?: number }
): Promise<void> {
  const running = await journal.reads.runningTurn()
  const turn = readAgentJournalTurn(running?.item.body)
  if (!running || turn?.state !== 'running') {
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
