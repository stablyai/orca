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
import { resolveAdmittedClaudeTranscriptPath } from './claude-at-rest-history-resolve'
import { claudeTranscriptItemKeys } from './claude-transcript-item-reader'
import { readClaudeTranscriptTail, type ClaudeTranscriptTail } from './claude-transcript-tail'
import { isClaudeTranscriptFinalReply } from './claude-transcript-turn-end'

type Cfg = {
  cache: src.AtRestHistorySourceCache
  timeoutMs: number
  maxBytes: number
  maxRecords: number
}

const safeId = (id: string) => id.length > 0 && id !== '.' && id !== '..' && !/[/\\\0]/.test(id)

export async function proveClaudeExternalHistoryAdvance(
  { record, journal, assertCurrent, committedAt, signal: outer }: AdvanceInput,
  { cache, timeoutMs, maxBytes, maxRecords }: Cfg,
  validateTail: (tail: ClaudeTranscriptTail) => boolean
): Promise<boolean> {
  const head = activeProviderContext(record).head?.handle
  const leafUuid = head ? enc.claudeProviderHandleLeafUuid(head) : undefined
  const okLoc =
    record.provider === 'claude' &&
    supportsClaudeStructuredLocation(record.location) &&
    isLegacyAgentSessionAccountHome(record.accountHome)
  const okHead =
    head &&
    leafUuid &&
    safeId(head.nativeId) &&
    enc.isAgentSessionProviderHandleInNamespace(head, enc.CLAUDE_STRUCTURED_HANDLE_NAMESPACE) &&
    pendingAgentSessionRewindFork(record.rewind, head.nativeId)?.replacesSessionId !== head.nativeId
  if (!Number.isFinite(committedAt) || committedAt <= 0 || !okLoc || !okHead) {
    return false
  }
  const pid = head.nativeId
  const launched = record.launchedAccount?.accountHome
  const home =
    launched && isLegacyAgentSessionAccountHome(launched) ? launched.path : record.accountHome.path
  const cwd = record.launchDirectory?.trim()
    ? record.launchDirectory
    : splitWorktreeIdForFilesystem(record.location.workspaceId)?.worktreePath
  const cur = journal.cursor()
  const boundary = `${cur.epoch}:${cur.sequence}`
  const identityKey = src.buildAtRestHistoryIdentityKey({
    sessionId: record.sessionId,
    runtime: `${record.location.executionHostId}:${record.location.wslDistro ?? ''}:${cwd ?? ''}`,
    provider: record.provider,
    home,
    head: `${pid}:${leafUuid}`,
    incarnation: record.currentFence,
    epoch: cur.epoch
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
      let proof = probed.kind === 'changed' ? probed.proof : null
      if (!proof) {
        const res = await resolveAdmittedClaudeTranscriptPath(home, pid, cwd, signal, assertCurrent)
        const st =
          res.kind === 'found'
            ? await cache.statAdmittedFile(res.transcriptPath, signal, assertCurrent)
            : null
        if (st?.kind !== 'found') {
          return (
            (res.kind === 'missing' || st?.kind === 'missing') &&
              cache.recordMissing(token, { signal, assertCurrent }),
            false
          )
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
      const reg = Boolean(prev && src.isAtRestHistoryProofRegressed(prev, proof))
      if (reg || (prev && proof.size <= prev.size) || proof.mtimeMs <= committedAt) {
        return (save(!reg && proof.mtimeMs <= committedAt), false)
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
      if (!tail || tail.rewound || !validateTail(tail)) {
        return (!invalid && !signal.aborted && save(false), false)
      }
      const replies = tail.rows.filter(isClaudeTranscriptFinalReply)
      const newer = replies.filter(
        (r) => typeof r.timestamp === 'string' && Date.parse(r.timestamp) > committedAt
      )
      if (replies.length === 0 || newer.length === 0) {
        return (save(replies.length === 0), false)
      }
      const groups = newer.map((r) => claudeTranscriptItemKeys(r, pid)).filter((k) => k.length > 0)
      const keys = [...new Set(groups.flat())]
      const rows = keys.length > 0 ? await journal.reads.historyItems(keys, { signal }) : []
      check()
      const seen = new Set(rows.filter((e) => e.item !== null || e.removed).map((e) => e.key))
      if (groups.some((g) => g.every((k) => !seen.has(k)))) {
        const re = await cache.statAdmittedFile(proof.transcriptPath, signal, assertCurrent)
        return re.kind === 'found' && src.isAtRestHistoryProofEqual(re.proof, proof)
      }
      return (save(true), false)
    })
  } finally {
    token.finish()
  }
}
