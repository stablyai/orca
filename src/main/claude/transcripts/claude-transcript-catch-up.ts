import {
  nativeCopyIds,
  usableJournalHistoryOrigin,
  type JournalHistoryOrigin
} from '../../native-chat/agent-session-journal/context-epochs/journal-history-origin'
import { recoverClaudeTranscript } from './claude-transcript-recovery'
import { stat } from 'node:fs/promises'
import { join } from 'node:path'
import type { StructuredAgentSessionEventSink } from '../../native-chat/agent-session-wire/journal-ingress/structured-agent-session-event-sink'
import {
  captureHistoryCatchUpView,
  runHistoryCatchUp
} from '../../native-chat/agent-session-wire/acquisition/structured-agent-session-history-catch-up'
import type { AgentJournalCursor } from '../../../shared/agent-session/journal/agent-session-journal-identity'
import type { StructuredAgentSessionLogger } from '../../native-chat/agent-session-wire/host/structured-agent-session-logger'
import { resolveSessionFilePath } from '../../native-chat/session-file-resolver'
import { createClaudeTranscriptImportPlan } from './claude-transcript-import-plan'
import { readClaudeTranscriptTail, type ClaudeTranscriptTail } from './claude-transcript-tail'
import { isClaudeTranscriptRootPrompt } from './claude-transcript-root-prompt'
import type { ClaudeTranscriptTurnEnd } from './claude-transcript-turn-end'
import {
  claudeTranscriptItemKeys,
  claudeTranscriptPromptUuids,
  createClaudeTranscriptItemReader
} from './claude-transcript-item-reader'

const DEFAULT_CLAUDE_CATCH_UP_TIMEOUT_MS = 30_000
/** What an import too big to land throws: retrying it unchanged lands nothing either. */
const OVER_CAPS = new Set(['too-large', 'history-workspace-too-large'])
/** Per chat with no saved turn end, for this app run: null when it isn't on its first turn (it never
 *  imports), else the transcript state its first turn was last imported or found over the caps at. */
const settledFirstTurns = new Map<string, { filePath: string; key: string } | null>()

/** What would change a first-turn import's outcome: the transcript's size and write time. */
async function transcriptKey(filePath: string): Promise<string | undefined> {
  const info = await stat(filePath).catch(() => null)
  return info ? `${info.size}:${info.mtimeMs}` : undefined
}

/** Settled this run and unchanged since: an open reads neither the journal nor the transcript. */
async function firstTurnSettled(sessionId: string): Promise<boolean> {
  const settled = settledFirstTurns.get(sessionId)
  return settled === null || (!!settled && (await transcriptKey(settled.filePath)) === settled.key)
}

type ClaudeHistoryView = {
  physicalCursor: AgentJournalCursor
  origin: JournalHistoryOrigin | null
  covered?: ReadonlySet<string>
  hasRows: boolean
  hasRunningTurn?: boolean
  /** Root turns the chat holds, bounded to 2 when only first-turn eligibility is needed. */
  turns: number
  newest?: string
}

// Rows after the saved turn-end leaf come from an external resume or interrupted local turn; skip items already held.

/** Display only and optional: it never settles a send and never gates opening. */
export async function catchUpClaudeTranscript(input: {
  sessionId: string
  providerSessionId: string
  leafUuid: string
  /** No turn end was saved (the first turn never finished in Orca): import after the first prompt. */
  fromFirstPrompt?: boolean
  claudeConfigDir: string
  /** Names the project bucket to probe first; without it every bucket is searched. */
  cwd?: string
  sink: StructuredAgentSessionEventSink
  signal?: AbortSignal
  assertCurrent?: () => void
  timeoutMs?: number
  logger?: StructuredAgentSessionLogger
  /** The transcript file, when the caller already found it. */
  transcriptPath?: string
  /** True when this session routes via a custom endpoint, 3P provider, or external credential. */
  externalAuth?: () => boolean
  /** A gone run's running turn: the import may join it, and reports where its rows ended it. */
  runningTurn?: {
    itemId: string
    userItemId?: string
    ended: (end: ClaudeTranscriptTurnEnd) => void
  }
  /** Optional bounds and validation for at-rest reconciliation. */
  maxBytes?: number
  maxRecords?: number
  checkpoint?: Parameters<typeof readClaudeTranscriptTail>[0]['checkpoint']
  strictSuffix?: boolean
  allowFullRecovery?: boolean
  skipEmptyCommit?: boolean
  skipIfRunningTurn?: boolean
  validateTail?: (tail: ClaudeTranscriptTail) => boolean
  /** Called only when catch-up declines deterministically (not on transient/stale/abort skips). */
  onDeterministicDecline?: () => void
  rethrowError?: (error: unknown) => boolean
}): Promise<boolean> {
  if (input.leafUuid === '' && input.fromFirstPrompt && (await firstTurnSettled(input.sessionId))) {
    return false
  }
  let complete = false
  let runningTurnEnd: ClaudeTranscriptTurnEnd | null = null
  let settle: (() => void) | undefined
  const outcome = await runHistoryCatchUp({
    agentName: 'Claude',
    scope: 'claude-transcript-catch-up',
    rethrowError: input.rethrowError,
    sessionId: input.sessionId,
    sink: input.sink,
    ...(input.signal ? { signal: input.signal } : {}),
    ...(input.assertCurrent ? { assertCurrent: input.assertCurrent } : {}),
    timeoutMs: input.timeoutMs ?? DEFAULT_CLAUDE_CATCH_UP_TIMEOUT_MS,
    ...(input.logger ? { logger: input.logger } : {}),
    readView: (history, signal): Promise<ClaudeHistoryView> =>
      captureHistoryCatchUpView(
        history,
        async () => {
          const hasRows = await history.reads.hasItems(signal)
          signal.throwIfAborted()
          const hasRunningTurn = input.skipIfRunningTurn
            ? (await history.reads.runningTurn({ signal })) !== null
            : false
          signal.throwIfAborted()
          const origin = await history.reads.historyOrigin(signal)
          const copy = usableJournalHistoryOrigin(origin)
          const covered =
            copy?.kind === 'native_copy' &&
            copy.unit === 'claude-entry' &&
            copy.agent === 'claude' &&
            copy.providerHandle.kind === 'claude' &&
            copy.providerHandle.sessionId === input.providerSessionId
              ? nativeCopyIds(copy)
              : undefined
          // Only first-turn catch-up without a saved leaf needs to know whether 1 or >1 root turn exists.
          const head =
            input.leafUuid === '' && !covered && input.fromFirstPrompt
              ? await history.reads.claudeHistoryHead(input.providerSessionId, signal)
              : { turns: 0 }
          return { hasRows, hasRunningTurn, origin, covered, ...head }
        },
        signal
      ),
    // An import over the caps leaves nothing behind; settled, so an unchanged chat doesn't retry it.
    prepare: (context) =>
      prepare(context).catch((error: unknown) => {
        if (error instanceof Error && OVER_CAPS.has(error.message)) {
          settle?.()
          input.onDeterministicDecline?.()
        }
        throw error
      })
  })
  if (outcome === 'nothing') {
    input.onDeterministicDecline?.()
  }
  const caughtUp = complete && (outcome === 'committed' || outcome === 'checked')
  if (caughtUp) {
    settle?.()
    // Only a whole import may end the turn: a reply cut short by the caps stays the death's to settle.
    if (runningTurnEnd) {
      input.runningTurn?.ended(runningTurnEnd)
    }
  }
  return caughtUp

  async function prepare({
    view,
    history,
    signal,
    check,
    yieldTurn,
    warn
  }: Parameters<Parameters<typeof runHistoryCatchUp<ClaudeHistoryView>>[0]['prepare']>[0]) {
    // Decided from the journal first, so a chat with nothing to import touches no files.
    const planned = await view()
    check()
    if (planned.hasRunningTurn) {
      return null
    }
    // Only a chat on its first turn: an older one without a saved leaf is left as it is.
    const afterFirstPrompt =
      input.leafUuid === '' && !planned.covered && !!input.fromFirstPrompt && planned.turns === 1
    if (input.leafUuid === '' && !planned.covered && !afterFirstPrompt) {
      if (input.fromFirstPrompt && planned.turns > 1) {
        settledFirstTurns.set(input.sessionId, null)
      }
      return null
    }
    const claudeProjectsDir = join(input.claudeConfigDir, 'projects')
    // A moved project can leave its transcript outside the cwd's bucket; the resolver probes both.
    const filePath =
      input.transcriptPath ??
      (await resolveSessionFilePath(
        'claude',
        input.providerSessionId,
        { claudeProjectsDir, ...(input.cwd ? { cwd: input.cwd } : {}) },
        signal
      ))
    check()
    if (!filePath) {
      return null
    }
    // Taken before any read, so a write landing during the import makes the next open retry.
    const key = afterFirstPrompt ? await transcriptKey(filePath) : undefined
    const settleHere = () => {
      if (key !== undefined) {
        settledFirstTurns.set(input.sessionId, { filePath, key })
      }
    }
    settle = settleHere
    // A first turn imported before reads on from its newest row, so a later open repeats nothing.
    const leaf = afterFirstPrompt ? (planned.newest ?? '') : input.leafUuid
    check()
    let leafAbsent = leaf === '' && (!!planned.covered || afterFirstPrompt)
    let invalidSuffix = false
    const tail = leafAbsent
      ? null
      : await readClaudeTranscriptTail({
          signal,
          filePath,
          leafUuid: leaf,
          checkpoint: input.checkpoint,
          ...(input.maxBytes === undefined ? {} : { maxBytes: input.maxBytes }),
          ...(input.maxRecords === undefined ? {} : { maxRecords: input.maxRecords }),
          ...(input.strictSuffix ? { strictSuffix: true } : {}),
          ...claudeTranscriptLeaf(leaf),
          check,
          onLeafAbsent: () => {
            leafAbsent = true
          },
          onInvalidSuffix: () => {
            invalidSuffix = true
          }
        })
    check()
    if (
      !tail &&
      !(input.allowFullRecovery !== false && leafAbsent && (planned.covered || afterFirstPrompt))
    ) {
      if (invalidSuffix) {
        return null
      }
      // Past the tail's read budget: as over the caps as a too-large import.
      settleHere()
      warn('leaf-not-in-tail')
      return null
    }
    if (tail && input.validateTail && !input.validateTail(tail)) {
      return null
    }
    const items = await createClaudeTranscriptItemReader(
      history.reads,
      input.sessionId,
      (tail?.rows ?? []).flatMap(claudeTranscriptPromptUuids),
      [
        ...(tail?.rows ?? []).flatMap((row) =>
          claudeTranscriptItemKeys(row, input.providerSessionId)
        ),
        ...(input.runningTurn ? [input.runningTurn.itemId] : [])
      ],
      input.runningTurn?.itemId,
      signal
    )
    const staging = createClaudeTranscriptImportPlan({
      sessionId: input.sessionId,
      providerSessionId: input.providerSessionId,
      epoch: history.cursor().epoch,
      items,
      rewound: planned.hasRows && !tail?.continued ? (tail?.rewound ?? !afterFirstPrompt) : null,
      check,
      ...(input.externalAuth ? { externalAuth: input.externalAuth } : {}),
      ...(input.runningTurn
        ? {
            runningTurn: {
              itemId: input.runningTurn.itemId,
              ...(input.runningTurn.userItemId ? { userItemId: input.runningTurn.userItemId } : {}),
              prompted: afterFirstPrompt
            }
          }
        : {})
    })
    try {
      // A tail starts after the first prompt; a whole-chain scan finds it first.
      let prompted = !afterFirstPrompt || tail !== null
      const restore = async (row: Record<string, unknown>) => {
        check()
        if (!prompted) {
          // The chat already shows its first prompt; the active chain after it is what's missing.
          prompted = isClaudeTranscriptRootPrompt(row)
        } else if (!planned.covered?.has(String(row.uuid))) {
          await items.loadRow(row, input.providerSessionId)
          await staging.restore(row)
        }
      }
      if (tail) {
        for (const row of tail.rows) {
          await restore(row)
          await yieldTurn()
        }
      } else {
        await recoverClaudeTranscript({
          filePath,
          signal,
          beforeChunk: async (rows) => {
            check()
            const uncovered = rows.filter((row) => !planned.covered?.has(String(row.uuid)))
            if (uncovered.length) {
              await items.loadRows(uncovered, input.providerSessionId)
            }
          },
          restore,
          yieldTurn
        })
      }
      const plans = await staging.finish()
      // A partial commit invalidates the checkpoint, so only allow a single append-only batch.
      if (tail?.continued && (items.dependencies.size > 0 || plans?.length !== 1)) {
        return null
      }
      complete = true
      runningTurnEnd = staging.runningTurnEnd()
      if (input.skipEmptyCommit && !plans?.some((p) => p.serializedMutations.length)) {
        return []
      }
      return plans
    } finally {
      staging.dispose()
    }
  }
}

/** A saved streamed block's message may have been cut short: its rows are read again. */
function claudeTranscriptLeaf(key: string): { throughMessage?: string } {
  return key.startsWith('block:')
    ? { throughMessage: key.slice('block:'.length, key.lastIndexOf(':')) }
    : {}
}
