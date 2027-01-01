// A Claude run that ended while Orca was closed may have finished its turn in its own transcript.
// Read that file (no Claude process) before the death settlement, so a finished turn isn't cut.

import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { waitForPromiseWithSignal } from '#shared/concurrency/abort-signal-reason'
import { PrioritySemaphore } from '#shared/concurrency/priority-semaphore'
import { isLegacyAgentSessionAccountHome } from '#shared/agent-session/lifecycle/accounts/agent-session-account-home'
import { activeProviderContext } from '#shared/agent-session/conversation-context/agent-session-provider-context'
import {
  CLAUDE_STRUCTURED_HANDLE_NAMESPACE,
  claudeProviderHandleLeafUuid,
  isAgentSessionProviderHandleInNamespace
} from '#shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle-encoding'
import {
  agentJournalItemKey as itemKey,
  agentJournalSubmissionKey
} from '#shared/agent-session/journal/agent-session-journal-item-key'
import { AGENT_JOURNAL_THREAD_SCOPE } from '#shared/agent-session/journal/agent-session-journal-types'
import {
  agentJournalTurnBody,
  readAgentJournalTurn
} from '#shared/agent-session/lifecycle/records/agent-session-turn-record'
import { getClaudeProfileRouter } from '../../claude-accounts/profiles/routing/claude-profile-installed-router'
import type { StructuredAgentSessionGoneRun } from '../../native-chat/agent-session-wire/host/structured-agent-session-conversation-open'
import { createAtRestHistorySink } from '../../native-chat/agent-session-wire/acquisition/structured-agent-session-at-rest-history-sink'
import { resolveSessionFilePath } from '../../native-chat/session-file-resolver'
import { supportsClaudeStructuredLocation } from '../structured/launch/claude-structured-location-support'
import { isPermanentJournalFailure } from '../../native-chat/agent-session-wire/recovery/structured-agent-session-recovery-retry'
import type * as pending from '../../native-chat/agent-session-wire/delivery/structured-agent-session-pending-gone-run-commit'
import { catchUpClaudeTranscript } from './claude-transcript-catch-up'
import { claudePromptUuidForSubmission } from '../structured/lifecycle/claude-structured-session-id'
import { claudeTurnPromptUuid } from './claude-turn-prompt-uuid'
import { scanClaudeUsageLimitProof } from './claude-usage-limit-proof'
import type { ClaudeTranscriptTurnEnd } from './claude-transcript-turn-end'
import { isStructuredAgentSessionCommandTurnId } from '#shared/agent-session/view/structured-agent-session-command-turn-identity'
import { claudeTranscriptPromptUuids } from './claude-transcript-item-reader'
import { readClaudeTranscriptTail, type ClaudeTranscriptTail } from './claude-transcript-tail'

/** Startup opens many chats at once; each reads at most one transcript tail. */
const CATCH_UPS = new PrioritySemaphore(4)
/** Opening the chat waits on this read: past these, the death settles it as it would without. */
const SLOT_WAIT_MS = 5_000
const FIND_MS = 5_000
const IMPORT_MS = 10_000

const acquireSlot = (signal?: AbortSignal) =>
  withTimeoutSignal(SLOT_WAIT_MS, signal, (s) => CATCH_UPS.acquire(0, s).catch(() => null))

function claudeGoneRunHead(r: StructuredAgentSessionGoneRun['record']) {
  const h = activeProviderContext(r).head?.handle
  const leafUuid = h && claudeProviderHandleLeafUuid(h)
  const ok =
    r.provider === 'claude' &&
    supportsClaudeStructuredLocation(r.location) &&
    isLegacyAgentSessionAccountHome(r.accountHome) &&
    h &&
    isAgentSessionProviderHandleInNamespace(h, CLAUDE_STRUCTURED_HANDLE_NAMESPACE)
  return ok ? { providerSessionId: h.nativeId, leafUuid } : null
}

export async function proveClaudeGoneRunUsageLimit(
  input: pending.StructuredAgentSessionPendingGoneRunProofInput
): Promise<pending.GoneRunUsageLimitProof> {
  const { record: rec, signal, assertCurrent: check, userItemId: uid, rootItemId: rid } = input
  const head = claudeGoneRunHead(rec)
  if (!head?.leafUuid || !uid || isStructuredAgentSessionCommandTurnId(input.turnId)) {
    return { kind: 'no-match' }
  }
  const release = await acquireSlot(signal)
  if (!release) {
    return { kind: 'unavailable' }
  }
  try {
    const { providerSessionId: sid, leafUuid } = head
    const found = await findTranscript(rec, sid, rec.launchDirectory, signal)
    check?.()
    signal?.throwIfAborted()
    if (!found) {
      return { kind: 'no-match' }
    }
    const throughMessage = leafUuid.startsWith('block:')
      ? leafUuid.slice(6, leafUuid.lastIndexOf(':'))
      : undefined
    const tail = await withTimeoutSignal(IMPORT_MS, signal, (s) => {
      const opt = { signal: s, filePath: found.filePath, leafUuid, throughMessage }
      return readClaudeTranscriptTail({ ...opt, check: () => (s.throwIfAborted(), check?.()) })
    })
    check?.()
    const rows = tail?.rows ?? []
    const uuids = [...new Set(rows.flatMap(claudeTranscriptPromptUuids))]
    const keyOf = (uuid: string) => itemKey({ provider: 'claude', sessionId: sid, uuid })
    const lRows = uuids.length
      ? await input.reads.claudeHistoryPrompts(rec.sessionId, uuids, signal)
      : []
    const local = new Map(lRows.map((r) => [r.uuid, r.itemId]))
    const keys = uuids.map(keyOf)
    const needC = uuids.length > 0 && !keys.includes(uid) && ![...local.values()].includes(uid)
    const cRows = needC ? await input.reads.canonicalItemIds(keys) : []
    const canon = new Map(cRows.map((r) => [r.itemId, r.canonicalItemId]))
    const match = (id: string) => {
      const k = keyOf(id)
      return k === uid || local.get(id) === uid || canon.get(k) === uid
    }
    const end = uuids.length ? scanClaudeUsageLimitProof(rows, sid, match, check, signal) : null
    if (end?.outcome !== 'failure' || !end.limitRow || end.at === undefined) {
      return { kind: 'no-match' }
    }
    const clientMessageId = `terminal-failure:claude:${rid}`
    return {
      kind: 'usage-limit',
      completedAt: Math.max(end.at, input.began),
      durationMs: end.durationMs,
      statusItemId: itemKey({ provider: 'orca', clientMessageId }),
      statusBody: end.limitRow,
      settlementId: `claude-transcript-turn-end:${rid}`
    }
  } catch (error) {
    check?.()
    if (signal?.aborted || isPermanentJournalFailure(error)) {
      throw error
    }
    return { kind: 'unavailable' }
  } finally {
    release()
  }
}

export async function catchUpClaudeGoneRun(
  input: StructuredAgentSessionGoneRun
): Promise<'incomplete' | void> {
  const { record, journal, signal, assertCurrent } = input
  const head = claudeGoneRunHead(record)
  if (!head) {
    return
  }
  const { providerSessionId } = head
  const runningItem = input.runningItem ?? (await journal.reads.runningTurn({ root: true }))?.item
  const running = readAgentJournalTurn(runningItem?.body)
  if (running && isStructuredAgentSessionCommandTurnId(running.turnId)) {
    return
  }
  // No turn end was saved yet (such as a first turn): read on from the running turn's own prompt.
  const fromPrompt = !head.leafUuid
  const leafUuid =
    head.leafUuid ?? claudeTurnPromptUuid(record.sessionId, providerSessionId, running?.userItemId)
  if (!leafUuid) {
    return
  }
  const release = await acquireSlot(signal)
  if (!release) {
    input.logger.warn("reading a gone Claude run's transcript waited too long", {
      scope: 'claude-gone-run',
      sessionId: record.sessionId
    })
    return 'incomplete'
  }
  try {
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
      sink: createAtRestHistorySink(input),
      timeoutMs: IMPORT_MS,
      assertCurrent,
      signal,
      rethrowError: assertCurrent && isPermanentJournalFailure,
      // Rows on a branch that left the prompt say nothing about its turn.
      ...(fromPrompt
        ? { allowFullRecovery: false, validateTail: (tail: ClaudeTranscriptTail) => !tail.rewound }
        : {}),
      onDeterministicDecline: () => {
        declined = true
      },
      // A command turn (such as a compaction) ends by its own result, never by a reply's text.
      ...(runningItem && running
        ? {
            runningTurn: {
              itemId: runningItem.itemId,
              ...(running.userItemId ? { userItemId: running.userItemId } : {}),
              prompted: fromPrompt,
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
      await completeRunningTurn(input, runningItem.itemId, read.end)
    }
  } finally {
    release()
  }
}

export async function claudeGoneRunNeverRead(
  record: StructuredAgentSessionGoneRun['record'],
  turnPrompt: string | undefined,
  clientMessageId: string
): Promise<boolean> {
  const { sessionId, launchDirectory } = record
  const session = claudeGoneRunHead(record)?.providerSessionId
  const leafUuid = session && claudeTurnPromptUuid(sessionId, session, turnPrompt)
  const filePath = leafUuid && (await findTranscript(record, session, launchDirectory))?.filePath
  // Null unless every line from the turn's own prompt to the end is whole.
  const read = { strictSuffix: true, check: () => {} }
  if (!filePath || !(await readClaudeTranscriptTail({ ...read, filePath, leafUuid }))) {
    return false
  }
  // Searched as text: messages Claude read together share one row, which names the others elsewhere.
  const sent = claudePromptUuidForSubmission(sessionId, agentJournalSubmissionKey(clientMessageId))
  return !(await readFile(filePath, 'utf8')).includes(sent)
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
  { journal, record, assertCurrent, signal }: StructuredAgentSessionGoneRun,
  itemId: string,
  end: ClaudeTranscriptTurnEnd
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
  assertCurrent?.()
  signal?.throwIfAborted()
  await journal.appendLifecycleBatch({
    settlementId: `claude-transcript-turn-end:${item.itemId}`,
    fence: record.currentFence,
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
