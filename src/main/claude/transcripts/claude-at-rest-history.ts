// Reconciles an idle Claude structured chat journal with completed external terminal turns on disk
// without spawning a Claude process, using the shared bounded file-proof cache.

import { splitWorktreeIdForFilesystem } from '../../../shared/worktree/id'
import { isLegacyAgentSessionAccountHome } from '../../../shared/agent-session/lifecycle/accounts/agent-session-account-home'
import { activeProviderContext } from '../../../shared/agent-session/conversation-context/agent-session-provider-context'
import {
  CLAUDE_STRUCTURED_HANDLE_NAMESPACE,
  claudeProviderHandleLeafUuid,
  isAgentSessionProviderHandleInNamespace
} from '../../../shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle-encoding'
import { createAtRestHistorySink } from '../../native-chat/agent-session-wire/acquisition/structured-agent-session-at-rest-history-sink'
import type { StructuredAgentSessionGoneRun } from '../../native-chat/agent-session-wire/host/structured-agent-session-conversation-open'
import type { StructuredAgentSessionExternalHistoryAdvanceInput as Advance } from '../../native-chat/agent-session-wire/host/structured-agent-session-idle-child-history-refresh'
import {
  buildAtRestHistoryIdentityKey,
  createAtRestHistorySourceCache,
  isAtRestHistoryProofEqual,
  isAtRestHistoryProofRegressed,
  type AtRestHistoryFileProof,
  type AtRestHistorySourceCache
} from '../../native-chat/agent-session-wire/host/structured-agent-session-at-rest-history-source'
import { pendingAgentSessionRewindFork } from '../../../shared/agent-session/lifecycle/rewind/agent-session-rewind'
import { isLocalCommandOutputText } from '../../../shared/native-chat/tools/native-chat-command-output'
import { claudeRecord } from '../structured/journal/claude-structured-item-translation'
import { supportsClaudeStructuredLocation } from '../structured/launch/claude-structured-location-support'
import { resolveAdmittedClaudeTranscriptPath } from './claude-at-rest-history-resolve'
import { decodeClaudeTranscriptLine } from '../../native-chat/transcript-decoding/transcript-line-decoders-claude'
import { isLocalCommandCaveatRow } from './claude-rewind-fork'
import { catchUpClaudeTranscript } from './claude-transcript-catch-up'
import type { ClaudeTranscriptTail } from './claude-transcript-tail'
import { isClaudeTranscriptFinalReply } from './claude-transcript-turn-end'
import { proveClaudeExternalHistoryAdvance } from './claude-at-rest-history-proof'

export const CLAUDE_AT_REST_TIMEOUT_MS = 10_000
export const CLAUDE_AT_REST_MAX_BYTES = 8 * 1024 * 1024
export const CLAUDE_AT_REST_MAX_RECORDS = 2_000

export type ClaudeAtRestHistoryReconciler = {
  reconcile: (input: StructuredAgentSessionGoneRun) => Promise<void>
  proveAdvance: (
    input: Advance
  ) => Promise<((signal?: AbortSignal) => Promise<boolean>) | undefined>
  forget: (sessionId: string) => void
  clear: () => void
  readonly cacheSize: number
}

const isSafeClaudeSessionId = (id: string): boolean =>
  id.length > 0 && id !== '.' && id !== '..' && !/[/\\\0]/.test(id)

/** At-rest catch-up stages only complete turns; an in-progress external turn stays dirty to retry. */
export function isCompleteClaudeAtRestTail(tail: ClaudeTranscriptTail): boolean {
  let complete = true
  for (const row of tail.rows) {
    if (row.type === 'system') {
      if (row.subtype === 'turn_duration' || row.subtype === 'local_command') {
        complete = true
      }
    } else if (row.type === 'user') {
      const content = claudeRecord(row.message)?.content
      complete =
        isLocalCommandCaveatRow(row) ||
        (typeof content === 'string' && isLocalCommandOutputText(content))
    } else if (
      row.type === 'attachment' &&
      decodeClaudeTranscriptLine(JSON.stringify(row), String(row.uuid))?.role === 'user'
    ) {
      complete = false
    } else if (row.type === 'assistant') {
      complete = isClaudeTranscriptFinalReply(row)
    }
  }
  return complete
}

export function createClaudeAtRestHistoryReconciler(options?: {
  cache?: AtRestHistorySourceCache
  now?: () => number
  timeoutMs?: number
  maxBytes?: number
  maxRecords?: number
}): ClaudeAtRestHistoryReconciler {
  const cache = options?.cache ?? createAtRestHistorySourceCache({ now: options?.now })
  const timeoutMs = options?.timeoutMs ?? CLAUDE_AT_REST_TIMEOUT_MS
  const maxBytes = options?.maxBytes ?? CLAUDE_AT_REST_MAX_BYTES
  const maxRecords = options?.maxRecords ?? CLAUDE_AT_REST_MAX_RECORDS

  const history = {
    async run(
      input: StructuredAgentSessionGoneRun | Advance
    ): Promise<((signal?: AbortSignal) => Promise<boolean>) | undefined> {
      const advance = 'settlement' in input ? input : undefined
      const { record, journal, logger, assertCurrent } = input
      const head = activeProviderContext(record).head?.handle
      const leafUuid = head ? claudeProviderHandleLeafUuid(head) : undefined
      if (
        record.provider !== 'claude' ||
        !supportsClaudeStructuredLocation(record.location) ||
        !isLegacyAgentSessionAccountHome(record.accountHome) ||
        !head ||
        !isAgentSessionProviderHandleInNamespace(head, CLAUDE_STRUCTURED_HANDLE_NAMESPACE) ||
        !isSafeClaudeSessionId(head.nativeId) ||
        !leafUuid ||
        pendingAgentSessionRewindFork(record.rewind, head.nativeId)?.replacesSessionId ===
          head.nativeId
      ) {
        return
      }
      const providerSessionId = head.nativeId
      const launched = record.launchedAccount?.accountHome
      const admittedHome =
        launched && isLegacyAgentSessionAccountHome(launched)
          ? launched.path
          : record.accountHome.path
      const cwd = record.launchDirectory?.trim()
        ? record.launchDirectory
        : splitWorktreeIdForFilesystem(record.location.workspaceId)?.worktreePath
      const identityKey = buildAtRestHistoryIdentityKey({
        sessionId: record.sessionId,
        runtime: `${record.location.executionHostId}:${record.location.wslDistro ?? ''}:${cwd ?? ''}`,
        provider: record.provider,
        home: admittedHome,
        head: JSON.stringify([
          providerSessionId,
          leafUuid,
          record.rewind?.operationId,
          record.rewind?.phase,
          record.providerContextBoundary?.operationId,
          advance && [
            advance.settlement.generation,
            advance.settlement.turns,
            advance.settlement.epoch
          ]
        ]),
        incarnation: record.currentFence,
        epoch: journal.cursor().epoch
      })
      const deadline = Date.now() + timeoutMs
      const expiry = AbortSignal.timeout(timeoutMs)
      const signal = input.signal ? AbortSignal.any([input.signal, expiry]) : expiry
      const token = cache.begin(record.sessionId, identityKey)
      try {
        signal.throwIfAborted()
        assertCurrent?.()
        const advanceBoundary = advance
          ? JSON.stringify([journal.cursor(), journal.physicalCursor()])
          : undefined
        const probed = await cache.probe({
          advanceBoundary,
          sessionId: record.sessionId,
          identityKey,
          signal,
          assertCurrent
        })
        if (
          (probed.kind === 'unchanged' && probed.status !== 'advanced') ||
          probed.kind === 'cooldown' ||
          probed.kind === 'unavailable'
        ) {
          return
        }

        let proof: AtRestHistoryFileProof
        if (probed.kind === 'changed' || probed.kind === 'unchanged') {
          proof = probed.proof
        } else {
          const resolved = await resolveAdmittedClaudeTranscriptPath(
            admittedHome,
            providerSessionId,
            cwd,
            signal,
            assertCurrent
          )
          if (resolved.kind !== 'found') {
            if (resolved.kind === 'missing') {
              cache.recordMissing(token, { signal, assertCurrent })
            }
            return
          }
          const statted = await cache.statAdmittedFile(
            resolved.transcriptPath,
            signal,
            assertCurrent
          )
          if (statted.kind !== 'found') {
            if (statted.kind === 'missing') {
              cache.recordMissing(token, { signal, assertCurrent })
            }
            return
          }
          proof = statted.proof
        }
        if (
          probed.kind !== 'unchanged' &&
          probed.previousCleanProof &&
          isAtRestHistoryProofRegressed(probed.previousCleanProof, proof)
        ) {
          cache.recordDeclined(token, { proof, signal, assertCurrent })
          return
        }

        const validateTail = (tail: ClaudeTranscriptTail) =>
          tail.rows.every(
            (row) => row.sessionId === undefined || row.sessionId === providerSessionId
          ) && isCompleteClaudeAtRestTail(tail)
        const current = async (active = signal) => {
          const latest = await cache.statAdmittedFile(proof.transcriptPath, active, assertCurrent)
          return latest.kind === 'found' && isAtRestHistoryProofEqual(latest.proof, proof)
        }
        if (advance) {
          const advanced =
            probed.kind === 'unchanged' ||
            (await proveClaudeExternalHistoryAdvance({
              ...advance,
              signal,
              providerSessionId,
              leafUuid,
              proof,
              maxBytes,
              maxRecords,
              validateTail
            }))
          if (!advanced) {
            if (await current()) {
              cache.recordDeclined(token, { proof, signal, assertCurrent })
            }
            return
          }
          if (probed.kind !== 'unchanged' && advanceBoundary) {
            cache.recordAdvance(token, { proof, boundary: advanceBoundary, signal, assertCurrent })
          }
          return async (interrupt) => {
            const active = interrupt ? AbortSignal.any([signal, interrupt]) : signal
            const selected = await resolveAdmittedClaudeTranscriptPath(
              admittedHome,
              providerSessionId,
              cwd,
              active,
              assertCurrent
            )
            return (
              selected.kind === 'found' &&
              selected.transcriptPath === proof.transcriptPath &&
              current(active)
            )
          }
        }
        let sourceChangedBeforeCommit = false
        let deterministicDecline = false
        const caughtUp = await catchUpClaudeTranscript({
          sessionId: record.sessionId,
          providerSessionId,
          leafUuid,
          claudeConfigDir: admittedHome,
          transcriptPath: proof.transcriptPath,
          ...(cwd ? { cwd } : {}),
          sink: createAtRestHistorySink(journal, record.currentFence, async () => {
            sourceChangedBeforeCommit = !(await current())
            return !sourceChangedBeforeCommit
          }),
          signal,
          ...(assertCurrent ? { assertCurrent } : {}),
          timeoutMs: Math.max(1, deadline - Date.now()),
          logger,
          maxBytes,
          maxRecords,
          strictSuffix: true,
          allowFullRecovery: false,
          skipEmptyCommit: true,
          skipIfRunningTurn: true,
          validateTail,
          onDeterministicDecline: () => {
            deterministicDecline = true
          }
        })
        if (caughtUp) {
          cache.commitClean(token, {
            proof,
            offset: proof.size,
            signal,
            assertCurrent
          })
        } else if (deterministicDecline && !sourceChangedBeforeCommit && !signal.aborted) {
          // Cache deterministic declines against the checked source stamp so reopens cost 1 stat.
          cache.recordDeclined(token, { proof, signal, assertCurrent })
        }
        return undefined
      } finally {
        token.finish()
      }
    }
  }
  return {
    async reconcile(input) {
      await history.run(input)
    },
    proveAdvance: (input) => history.run(input),
    forget: (sessionId) => cache.forget(sessionId),
    clear: () => cache.clear(),
    get cacheSize() {
      return cache.size
    }
  }
}
