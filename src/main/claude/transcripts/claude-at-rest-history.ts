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
import { isLocalCommandOutputText } from '../../../shared/native-chat/tools/native-chat-command-output'
import { claudeRecord } from '../structured/journal/claude-structured-item-translation'
import { supportsClaudeStructuredLocation } from '../structured/launch/claude-structured-location-support'
import { resolveAdmittedClaudeTranscriptPath } from './claude-at-rest-history-resolve'
import { decodeClaudeTranscriptLine } from '../../native-chat/transcript-decoding/transcript-line-decoders-claude'
import { isLocalCommandCaveatRow } from './claude-rewind-fork'
import { catchUpClaudeTranscript } from './claude-transcript-catch-up'
import type { ClaudeTranscriptTail } from './claude-transcript-tail'
import { isClaudeTranscriptRootPrompt } from './claude-transcript-root-prompt'
import { isClaudeTranscriptFinalReply } from './claude-transcript-turn-end'

export const CLAUDE_AT_REST_TIMEOUT_MS = 10_000
export const CLAUDE_AT_REST_MAX_BYTES = 8 * 1024 * 1024
export const CLAUDE_AT_REST_MAX_RECORDS = 2_000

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

        const prior = probed.previousCleanProof
        const checkpoint = prior?.checkpoint
        const resume =
          checkpoint &&
          checkpoint.boundary === cursorBoundaryKey(cursor) &&
          prior.transcriptPath === proof.transcriptPath &&
          prior.ino === proof.ino &&
          prior.size < proof.size
            ? { uuid: checkpoint.rowId, sessionId: providerSessionId, offset: prior.size }
            : undefined
        let lastRowId: string | undefined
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
          maxBytes,
          maxRecords,
          strictSuffix: true,
          checkpoint: resume,
          allowFullRecovery: false,
          skipEmptyCommit: true,
          skipIfRunningTurn: true,
          validateTail: (tail) => {
            const last = tail.rows.at(-1)
            if (
              !tail.rewound &&
              tail.rows.some(isClaudeTranscriptRootPrompt) &&
              last?.sessionId === providerSessionId &&
              typeof last.uuid === 'string'
            ) {
              lastRowId = last.uuid
            }
            return (
              tail.rows.every(
                (row) => row.sessionId === undefined || row.sessionId === providerSessionId
              ) && isCompleteClaudeAtRestTail(tail)
            )
          },
          onDeterministicDecline: () => {
            deterministicDecline = true
          }
        })
        if (caughtUp) {
          const boundary = cursorBoundaryKey(journal.cursor())
          cache.commitClean(token, {
            proof: lastRowId ? { ...proof, checkpoint: { boundary, rowId: lastRowId } } : proof,
            boundary,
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
