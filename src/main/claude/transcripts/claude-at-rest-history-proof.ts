// Read-only positive-advance proof for idle Claude chats before retiring a warm child.

import { splitWorktreeIdForFilesystem } from '../../../shared/worktree/id'
import { isLegacyAgentSessionAccountHome } from '../../../shared/agent-session/lifecycle/accounts/agent-session-account-home'
import { activeProviderContext } from '../../../shared/agent-session/conversation-context/agent-session-provider-context'
import * as enc from '../../../shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle-encoding'
import { pendingAgentSessionRewindFork } from '../../../shared/agent-session/lifecycle/rewind/agent-session-rewind'
import type { StructuredAgentSessionExternalHistoryAdvanceInput as AdvanceInput } from '../../native-chat/agent-session-wire/host/structured-agent-session-conversation-open'
import { withAtRestProofSignal } from '../../native-chat/agent-session-wire/host/structured-agent-session-at-rest-history-refresh'
import * as src from '../../native-chat/agent-session-wire/host/structured-agent-session-at-rest-history-source'
import { supportsClaudeStructuredLocation } from '../structured/launch/claude-structured-location-support'
import { isCompleteClaudeAtRestTail } from './claude-at-rest-history'
import { resolveAdmittedClaudeTranscriptPath } from './claude-at-rest-history-resolve'
import { claudeTranscriptItemKeys } from './claude-transcript-item-reader'
import { readClaudeTranscriptTail } from './claude-transcript-tail'
import { isClaudeTranscriptFinalReply } from './claude-transcript-turn-end'

type ProofConfig = {
  cache: src.AtRestHistorySourceCache
  timeoutMs: number
  maxBytes: number
  maxRecords: number
}

const safeId = (id: string) => id.length > 0 && id !== '.' && id !== '..' && !/[/\\\0]/.test(id)

export async function proveClaudeExternalHistoryAdvance(
  { record, journal, assertCurrent, committedAt, signal: outer }: AdvanceInput,
  { cache, timeoutMs, maxBytes, maxRecords }: ProofConfig
): Promise<boolean> {
  const head = activeProviderContext(record).head?.handle
  const leafUuid = head ? enc.claudeProviderHandleLeafUuid(head) : undefined
  if (
    !Number.isFinite(committedAt) ||
    committedAt <= 0 ||
    record.provider !== 'claude' ||
    !supportsClaudeStructuredLocation(record.location) ||
    !isLegacyAgentSessionAccountHome(record.accountHome) ||
    !head ||
    !enc.isAgentSessionProviderHandleInNamespace(head, enc.CLAUDE_STRUCTURED_HANDLE_NAMESPACE) ||
    !safeId(head.nativeId) ||
    !leafUuid ||
    pendingAgentSessionRewindFork(record.rewind, head.nativeId)?.replacesSessionId === head.nativeId
  ) {
    return false
  }
  const pid = head.nativeId
  const launched = record.launchedAccount?.accountHome
  const home =
    launched && isLegacyAgentSessionAccountHome(launched) ? launched.path : record.accountHome.path
  const cwd =
    record.launchDirectory?.trim() ||
    splitWorktreeIdForFilesystem(record.location.workspaceId)?.worktreePath
  const cursor = journal.cursor()
  const boundary = `${cursor.epoch}:${cursor.sequence}`
  const identityKey = src.buildAtRestHistoryIdentityKey({
    sessionId: record.sessionId,
    runtime: `${record.location.executionHostId}:${record.location.wslDistro ?? ''}:${cwd ?? ''}`,
    provider: record.provider,
    home,
    head: `${pid}:${leafUuid}`,
    incarnation: record.currentFence,
    epoch: cursor.epoch
  })
  const token = cache.begin(record.sessionId, identityKey)
  try {
    return await withAtRestProofSignal(outer, timeoutMs, async (signal) => {
      const check = () => (signal.throwIfAborted(), assertCurrent?.())
      check()
      const probed = await cache.probe({
        sessionId: record.sessionId,
        identityKey,
        boundary,
        signal,
        assertCurrent
      })
      if (probed.kind !== 'changed' && probed.kind !== 'miss') {
        return false
      }
      let proof: src.AtRestHistoryFileProof
      if (probed.kind === 'changed') {
        proof = probed.proof
      } else {
        const res = await resolveAdmittedClaudeTranscriptPath(home, pid, cwd, signal, assertCurrent)
        const st =
          res.kind === 'found'
            ? await cache.statAdmittedFile(res.transcriptPath, signal, assertCurrent)
            : null
        if (st?.kind !== 'found') {
          if (res.kind === 'missing' || st?.kind === 'missing') {
            cache.recordMissing(token, { signal, assertCurrent })
          }
          return false
        }
        proof = st.proof
      }
      const save = (clean: boolean) =>
        (clean ? cache.commitClean : cache.recordDeclined)(token, {
          proof,
          boundary,
          offset: proof.size,
          signal,
          assertCurrent
        })
      const prev = probed.previousCleanProof
      const regressed = Boolean(prev && src.isAtRestHistoryProofRegressed(prev, proof))
      if (regressed || (prev && proof.size <= prev.size) || proof.mtimeMs <= committedAt) {
        save(!regressed && proof.mtimeMs <= committedAt)
        return false
      }
      let invalid = false
      const tail = await readClaudeTranscriptTail({
        filePath: proof.transcriptPath,
        leafUuid,
        maxBytes,
        maxRecords,
        strictSuffix: true,
        check,
        onInvalidSuffix: () => (invalid = true)
      })
      check()
      if (!tail || tail.rewound || !isCompleteClaudeAtRestTail(tail)) {
        if (!invalid && !signal.aborted) {
          save(false)
        }
        return false
      }
      const replies = tail.rows.filter(isClaudeTranscriptFinalReply)
      const newer = replies.filter(
        (r) => typeof r.timestamp === 'string' && Date.parse(r.timestamp) > committedAt
      )
      if (replies.length === 0 || newer.length === 0) {
        save(replies.length === 0)
        return false
      }
      const replyKeys = newer
        .map((reply) => claudeTranscriptItemKeys(reply, pid))
        .filter((k) => k.length > 0)
      const allKeys = [...new Set(replyKeys.flat())]
      if (allKeys.length === 0) {
        save(true)
        return false
      }
      const existing = new Set(
        (await journal.reads.historyItems(allKeys, { signal }))
          .filter((entry) => entry.item !== null || entry.removed)
          .map((entry) => entry.key)
      )
      check()
      if (replyKeys.some((keys) => keys.every((key) => !existing.has(key)))) {
        const re = await cache.statAdmittedFile(proof.transcriptPath, signal, assertCurrent)
        return re.kind === 'found' && src.isAtRestHistoryProofEqual(re.proof, proof)
      }
      save(true)
      return false
    })
  } finally {
    token.finish()
  }
}
