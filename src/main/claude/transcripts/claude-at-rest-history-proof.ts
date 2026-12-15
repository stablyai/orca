import type { StructuredAgentSessionGoneRun as Run } from '../../native-chat/agent-session-wire/host/structured-agent-session-conversation-open'
import type { AtRestHistoryFileProof as Proof } from '../../native-chat/agent-session-wire/host/structured-agent-session-at-rest-history-source'
import { claudeTranscriptItemKeys } from './claude-transcript-item-reader'
import { readClaudeTranscriptTail, type ClaudeTranscriptTail } from './claude-transcript-tail'
import { isClaudeTranscriptFinalReply } from './claude-transcript-turn-end'

export async function proveClaudeExternalHistoryAdvance(input: {
  journal: Run['journal']
  committedAt: number
  signal: AbortSignal
  assertCurrent?: Run['assertCurrent']
  providerSessionId: string
  leafUuid: string
  proof: Proof
  previous: Proof | undefined
  maxBytes: number
  maxRecords: number
  validateTail: (tail: ClaudeTranscriptTail) => boolean
  current: () => Promise<boolean>
  save: (clean: boolean) => void
}): Promise<boolean> {
  const { signal, committedAt, proof, previous, save } = input
  if ((previous && proof.size <= previous.size) || proof.mtimeMs <= committedAt) {
    save(proof.mtimeMs <= committedAt)
    return false
  }
  const check = () => (signal.throwIfAborted(), input.assertCurrent?.())
  let invalid = false
  const tail = await readClaudeTranscriptTail({
    filePath: proof.transcriptPath,
    leafUuid: input.leafUuid,
    maxBytes: input.maxBytes,
    maxRecords: input.maxRecords,
    strictSuffix: true,
    signal,
    check,
    onInvalidSuffix: () => (invalid = true)
  })
  check()
  if (!tail || tail.rewound || !input.validateTail(tail)) {
    return (!invalid && !signal.aborted && save(false), false)
  }
  const replies = tail.rows.filter(isClaudeTranscriptFinalReply)
  const newer = replies.filter(
    (r) => typeof r.timestamp === 'string' && Date.parse(r.timestamp) > committedAt
  )
  if (replies.length === 0 || newer.length === 0) {
    return (save(replies.length === 0), false)
  }
  const groups = newer
    .map((r) => claudeTranscriptItemKeys(r, input.providerSessionId))
    .filter((k) => k.length > 0)
  const keys = [...new Set(groups.flat())]
  const rows = keys.length > 0 ? await input.journal.reads.historyItems(keys, { signal }) : []
  check()
  const seen = new Set(rows.filter((e) => e.item !== null || e.removed).map((e) => e.key))
  if (groups.some((g) => g.every((k) => !seen.has(k)))) {
    return input.current()
  }
  save(true)
  return false
}
