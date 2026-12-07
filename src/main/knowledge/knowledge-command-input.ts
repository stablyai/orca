import { prepareKnowledgeCommandFlush } from './knowledge-prepare-command-flush'
import { requireStructuredHost } from '../bots/bot-chat-session'
import { isOrcaSessionId } from '../../shared/agent-session/identity/orca-session-address'
import { randomUUID } from 'node:crypto'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import type { StructuredAgentSessionTurnContext } from '../native-chat/agent-session-wire/structured-agent-session-turn-context'
import { agentJournalSubmissionKey } from '../../shared/agent-session/journal/agent-session-journal-item-key'
import {
  knowledgeFlushStateSchema,
  type KnowledgeFlushState
} from '../../shared/knowledge/knowledge-flush-state'
import { knowledgeDigest } from './knowledge-record-codec'

export const KNOWLEDGE_FLUSH_TEXT = `Host pre-compaction Knowledge flush.
Before this conversation is compacted, retain durable decisions, preferences, corrections, commitments, final outcomes, and facts about people or projects from the existing conversation. Quote the supporting excerpts and attribution. Skip progress reports and secrets. Do not invent facts.
Only Knowledge remember and save_page may persist during this turn; Knowledge read tools remain available. Consult status and current records for their vault, ontology, revision and hash fences. A save_page with a title may omit requestId in this host flush; retries use the same payload. Do not spawn workers, alter files directly, or run /compact yourself. If nothing durable needs saving, save nothing. Finish with a short acknowledgement after the tools settle.`

export function knowledgeCommandInput(
  runtime: OrcaRuntimeService
): NonNullable<StructuredAgentSessionTurnContext['commandInput']> {
  return async ({ sessionId, journal, submission, work }) => {
    const body = await journal.reads.itemBody(agentJournalSubmissionKey(submission.clientMessageId))
    if (body?.kind !== 'message' || body.command?.name !== 'compact') {
      return submission
    }
    if (!isOrcaSessionId(sessionId)) {
      return submission
    }
    const store = (await requireStructuredHost(runtime)).deps.store
    const record = store?.getRecord(sessionId)
    if (!record) {
      return submission
    }
    const epoch = journal.cursor().epoch
    let stage =
      record.knowledgeFlush === undefined
        ? null
        : knowledgeFlushStateSchema.parse(record.knowledgeFlush)
    if (
      stage?.commandMessageId !== submission.clientMessageId ||
      stage.sessionId !== sessionId ||
      stage.epoch !== epoch
    ) {
      if (work?.activeTurnId()) {
        return null
      }
      const plan = await prepareKnowledgeCommandFlush(runtime, sessionId)
      if (!plan) {
        return submission
      }
      const next: KnowledgeFlushState = {
        flushId: randomUUID(),
        sessionId,
        commandMessageId: submission.clientMessageId,
        epoch,
        fence: record.lease.runtimeFence,
        phase: 'prepared',
        source: plan.source
      }
      await store.updateRecord(sessionId, {
        kind: 'knowledge-flush',
        value: next,
        expectedFence: record.lease.runtimeFence,
        expectedFlushId: stage?.flushId ?? null,
        now: Date.now()
      })
      stage = next
    }
    if (stage.phase === 'finished') {
      return submission
    }
    let flush = await journal.reads.submission(stage.flushId)
    if (stage.fence !== record.lease.runtimeFence) {
      if (flush && (flush.dispatchState !== 'pending' || flush.handedOverAt !== undefined)) {
        throw new Error('Knowledge flush ownership changed; compaction requires explicit retry')
      }
      stage = { ...stage, fence: record.lease.runtimeFence }
      await store.updateRecord(sessionId, {
        kind: 'knowledge-flush',
        value: stage,
        expectedFence: record.lease.runtimeFence,
        expectedFlushId: stage.flushId,
        now: Date.now()
      })
    }
    if (!flush) {
      const prompt = {
        kind: 'message' as const,
        role: 'user' as const,
        blocks: [{ type: 'text' as const, text: KNOWLEDGE_FLUSH_TEXT }]
      }
      await journal.appendSubmission({
        clientMessageId: stage.flushId,
        payloadFingerprint: knowledgeDigest(JSON.stringify(prompt)),
        body: prompt,
        fence: record.lease.runtimeFence,
        handoverRecorded: true,
        origin: 'host'
      })
      flush = await journal.reads.submission(stage.flushId)
    }
    if (!flush) {
      throw new Error('Knowledge flush submission was not retained')
    }
    if (flush.dispatchState === 'pending') {
      return work?.activeTurnId() ? null : flush
    }
    if (flush.dispatchState !== 'accepted') {
      throw new Error('Knowledge flush delivery is unconfirmed; compaction was not started')
    }
    const window = await journal.reads.operationWindow({
      operationIds: [stage.flushId],
      anchorsOnly: true,
      throughAnchoredTurns: true,
      withoutTurnAhead: true,
      turnShape: true
    })
    const ended = window.snapshot.items.findLast(
      (item) => item.agentId === undefined && item.body.kind === 'turn'
    )
    if (work?.activeTurnId() || ended?.body.kind !== 'turn' || ended.body.state === 'running') {
      return null
    }
    if (ended.body.state !== 'completed' || ended.body.outcome !== 'success') {
      throw new Error('Knowledge flush did not finish successfully; compaction was not started')
    }
    await store.updateRecord(sessionId, {
      kind: 'knowledge-flush',
      value: { ...stage, phase: 'finished' },
      expectedFence: record.lease.runtimeFence,
      expectedFlushId: stage.flushId,
      now: Date.now()
    })
    return submission
  }
}
