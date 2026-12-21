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
import {
  buildAtRestHistoryIdentityKey,
  createAtRestHistorySourceCache,
  isAtRestHistoryProofEqual,
  isAtRestHistoryProofRegressed,
  type AtRestHistoryFileProof,
  type AtRestHistorySourceCache
} from '../../native-chat/agent-session-wire/host/structured-agent-session-at-rest-history-source'
import { pendingAgentSessionRewindFork } from '../../../shared/agent-session/lifecycle/rewind/agent-session-rewind'
import { supportsClaudeStructuredLocation } from '../structured/launch/claude-structured-location-support'
import { resolveAdmittedClaudeTranscriptPath } from './claude-at-rest-history-resolve'
import { isCompleteClaudeTranscriptTail } from './claude-transcript-newest-window'
import { catchUpClaudeTranscript } from './claude-transcript-catch-up'
import { CLAUDE_TRANSCRIPT_TAIL_MAX_BYTES } from './claude-transcript-tail'
import { HISTORY_CATCH_UP_MAX_IMPORT_ROWS } from '../../native-chat/agent-session-wire/acquisition/structured-agent-session-history-catch-up-batches'

export const CLAUDE_AT_REST_TIMEOUT_MS = 10_000
// Idle and live imports must start at the same byte boundary so neither backfills behind the other.
export const CLAUDE_AT_REST_MAX_BYTES = CLAUDE_TRANSCRIPT_TAIL_MAX_BYTES
// Leave room for transcript bookkeeping alongside the rows an import can write.
export const CLAUDE_AT_REST_MAX_RECORDS = 2 * HISTORY_CATCH_UP_MAX_IMPORT_ROWS

export type ClaudeAtRestHistoryReconciler = {
  reconcile: (input: StructuredAgentSessionGoneRun) => Promise<void>
  forget: (sessionId: string) => void
  clear: () => void
  readonly cacheSize: number
}

const isSafeClaudeSessionId = (id: string): boolean =>
  id.length > 0 && id !== '.' && id !== '..' && !/[/\\\0]/.test(id)

const cursorBoundaryKey = (cursor: { epoch: string; sequence: number }): string =>
  `${cursor.epoch}:${cursor.sequence}`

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

  return {
    async reconcile(input) {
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
      const cursor = journal.cursor()
      const identityKey = buildAtRestHistoryIdentityKey({
        sessionId: record.sessionId,
        runtime: `${record.location.executionHostId}:${record.location.wslDistro ?? ''}:${cwd ?? ''}`,
        provider: record.provider,
        home: admittedHome,
        head: `${providerSessionId}:${leafUuid}`,
        incarnation: record.currentFence,
        epoch: cursor.epoch
      })
      const deadline = Date.now() + timeoutMs
      const controller = new AbortController()
      const timer = setTimeout(() => controller.abort(new Error('at-rest-deadline')), timeoutMs)
      timer.unref?.()
      const onAbort = () => controller.abort(input.signal?.reason)
      input.signal?.addEventListener('abort', onAbort, { once: true })
      if (input.signal?.aborted) {
        onAbort()
      }
      const token = cache.begin(record.sessionId, identityKey)
      try {
        controller.signal.throwIfAborted()
        assertCurrent?.()
        const probed = await cache.probe({
          sessionId: record.sessionId,
          identityKey,
          boundary: cursorBoundaryKey(cursor),
          signal: controller.signal,
          assertCurrent
        })
        if (
          probed.kind === 'unchanged' ||
          probed.kind === 'cooldown' ||
          probed.kind === 'unavailable'
        ) {
          return
        }

        let proof: AtRestHistoryFileProof
        if (probed.kind === 'changed') {
          proof = probed.proof
        } else {
          const resolved = await resolveAdmittedClaudeTranscriptPath(
            admittedHome,
            providerSessionId,
            cwd,
            controller.signal,
            assertCurrent
          )
          if (resolved.kind !== 'found') {
            if (resolved.kind === 'missing') {
              cache.recordMissing(token, { signal: controller.signal, assertCurrent })
            }
            return
          }
          const statted = await cache.statAdmittedFile(
            resolved.transcriptPath,
            controller.signal,
            assertCurrent
          )
          if (statted.kind !== 'found') {
            if (statted.kind === 'missing') {
              cache.recordMissing(token, { signal: controller.signal, assertCurrent })
            }
            return
          }
          proof = statted.proof
        }
        if (
          probed.previousCleanProof &&
          isAtRestHistoryProofRegressed(probed.previousCleanProof, proof)
        ) {
          cache.recordDeclined(token, {
            proof,
            boundary: cursorBoundaryKey(cursor),
            signal: controller.signal,
            assertCurrent
          })
          return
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
            const rechecked = await cache.statAdmittedFile(
              proof.transcriptPath,
              controller.signal,
              assertCurrent
            )
            const unchanged =
              rechecked.kind === 'found' && isAtRestHistoryProofEqual(rechecked.proof, proof)
            if (!unchanged) {
              sourceChangedBeforeCommit = true
            }
            return unchanged
          }),
          signal: controller.signal,
          ...(assertCurrent ? { assertCurrent } : {}),
          timeoutMs: Math.max(1, deadline - Date.now()),
          logger,
          ...(maxBytes === CLAUDE_TRANSCRIPT_TAIL_MAX_BYTES ? { newestWindow: 'display' } : {}),
          maxBytes,
          maxRecords,
          strictSuffix: true,
          allowFullRecovery: false,
          skipEmptyCommit: true,
          skipIfRunningTurn: true,
          validateTail: (tail) =>
            tail.rows.every(
              (row) => row.sessionId === undefined || row.sessionId === providerSessionId
            ) && isCompleteClaudeTranscriptTail(tail),
          onDeterministicDecline: () => {
            deterministicDecline = true
          }
        })
        if (caughtUp) {
          cache.commitClean(token, {
            proof,
            boundary: cursorBoundaryKey(journal.cursor()),
            offset: proof.size,
            signal: controller.signal,
            assertCurrent
          })
        } else if (
          deterministicDecline &&
          !sourceChangedBeforeCommit &&
          !controller.signal.aborted
        ) {
          // Cache deterministic declines against the checked proof+boundary so reopens cost 1 stat.
          cache.recordDeclined(token, {
            proof,
            boundary: cursorBoundaryKey(cursor),
            signal: controller.signal,
            assertCurrent
          })
        }
      } finally {
        token.finish()
        clearTimeout(timer)
        input.signal?.removeEventListener('abort', onAbort)
      }
    },
    forget: (sessionId) => cache.forget(sessionId),
    clear: () => cache.clear(),
    get cacheSize() {
      return cache.size
    }
  }
}
