import type { StructuredAgentSessionHost } from '../../../../../native-chat/agent-session-wire/host/structured-agent-session-host'
import { journalSqlReads } from '../../../../../native-chat/agent-session-journal/journal-sql-reads'
import type { UnsentThreadResult } from '../../../../../../shared/rpc-contract/structured-agent-session/unsent-thread-params'

// 先看准入、撤回和 consumedAs，再核对最终投递的正文，不能凭原始卡片清稿。
export async function threadAnswer(
  host: Pick<StructuredAgentSessionHost, 'sendAnswer' | 'queuedSendAnswer'> & {
    deps: Pick<StructuredAgentSessionHost['deps'], 'journalDatabase'> & {
      store: Pick<StructuredAgentSessionHost['deps']['store'], 'getOperationRow'>
    }
  },
  id: string,
  caller: string,
  operation: string,
  fingerprint: string
): Promise<UnsentThreadResult['answer']> {
  if (fingerprint.startsWith('goal:')) {
    const row = host.deps.store.getOperationRow(caller, operation)
    if (!row || row.fingerprint !== fingerprint.slice(5)) {
      return 'rejected'
    }
    if (row.outcome.status === 'pending' || row.outcome.status === 'unknown') {
      return 'waiting'
    }
    return row.outcome.status === 'succeeded' && row.outcome.sessionId === id
      ? 'accepted'
      : row.outcome.status === 'failed'
        ? 'rejected'
        : 'changed'
  }
  const status = await host.sendAnswer(id, operation)
  if (status.kind === 'waiting' || status.kind === 'unknown' || status.kind === 'unreadable') {
    return 'waiting'
  }
  if (status.kind !== 'accepted') {
    return 'rejected'
  }
  const card = await host.queuedSendAnswer(id, operation)
  const final =
    card && 'submission' in card
      ? card.submission
      : await journalSqlReads(host.deps.journalDatabase.readers, id).submission(operation)
  return final?.dispatchState === 'accepted' && final.payloadFingerprint === fingerprint
    ? 'accepted'
    : 'changed'
}

// 无须加载会话即可判断等待投递的输入。
export async function empty(host: StructuredAgentSessionHost, id: string) {
  const reads = journalSqlReads(host.deps.journalDatabase.readers, id)
  const [work, pending, queue, accepted, recoverable] = await Promise.all([
    host.currentWork(id),
    reads.pendingSubmissions(),
    reads.queue({ kind: 'list', facts: { reopenFloor: null } }),
    reads.latestPersonAcceptedAt(),
    reads.input({ kind: 'recoverable-submissions' })
  ])
  return (
    !work?.working() &&
    !work?.hasActionablePrompt() &&
    !pending.length &&
    queue.kind === 'list' &&
    !queue.cards.length &&
    accepted === null &&
    !recoverable.submissions.length
  )
}
