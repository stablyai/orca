import type { AgentJournalItemIdentity } from '../../../../shared/agent-session/journal/agent-session-journal-identity'
import type {
  AgentJournalApprovalItem,
  AgentJournalUrlApprovalSubject
} from '../../../../shared/agent-session/journal/agent-session-journal-types'
import type { AgentJournalTurnScope } from '../../../../shared/agent-session/journal/agent-session-journal-turn-scope'
import { BoundedMap } from '../../../../shared/collections/bounded-map'
import { isUrlApprovalSubject } from '../../../../shared/agent-session/requests/prompts/agent-session-approval-subject'
import type { StructuredAgentSessionEventSink } from '../../../native-chat/agent-session-wire/journal-ingress/structured-agent-session-event-sink'
import { estimateStructuredAgentSessionItemBytes } from '../../../native-chat/agent-session-wire/journal-ingress/structured-agent-session-event-sink-estimate'

const SUBJECT_REVISION_OVERHEAD_BYTES = 8_192

type Entry = {
  promptKey: string
  identity: AgentJournalItemIdentity
  subject: AgentJournalUrlApprovalSubject
  reservedBytes: number
  turnScope: AgentJournalTurnScope
  answered: boolean
  completedAt?: number
}

/** Tracks open Claude URL elicitations by (server, elicitationId) until answered and completed. */
export class ClaudeUrlElicitations {
  private readonly open = new BoundedMap<string, Entry>({ maxEntries: 64 })
  constructor(
    private readonly sink: Pick<StructuredAgentSessionEventSink, 'tryReviseResolvedItemAndPublish'>
  ) {}

  track(
    input: Pick<Entry, 'promptKey' | 'identity' | 'turnScope'> & {
      body: AgentJournalApprovalItem
      serverName: string
      elicitationId: string
    }
  ): void {
    const { body, identity, serverName, elicitationId, promptKey, turnScope } = input
    if (!isUrlApprovalSubject(body.subject)) {
      return
    }
    const reservedBytes =
      estimateStructuredAgentSessionItemBytes(identity, body) + SUBJECT_REVISION_OVERHEAD_BYTES
    this.open.set(JSON.stringify([serverName, elicitationId]), {
      promptKey,
      identity,
      subject: body.subject,
      reservedBytes,
      turnScope,
      answered: false
    })
  }

  resolve(promptKey: string, accepted = true): void {
    const found = [...this.open.entries()].find(([, entry]) => entry.promptKey === promptKey)
    if (!found) {
      return
    }
    if (!accepted) {
      this.open.delete(found[0])
      return
    }
    found[1].answered = true
    if (found[1].completedAt !== undefined) {
      this.finish(...found)
    }
  }

  forget(promptKey: string): void {
    this.resolve(promptKey, false)
  }

  complete(message: Record<string, unknown>, at: number): boolean {
    if (message.type !== 'system' || message.subtype !== 'elicitation_complete') {
      return false
    }
    const { mcp_server_name: server, elicitation_id: id } = message
    const key =
      typeof server === 'string' && typeof id === 'string' && id
        ? JSON.stringify([server, id])
        : null
    const entry = key ? this.open.get(key) : undefined
    if (key && entry && entry.completedAt === undefined) {
      entry.completedAt = at
      if (entry.answered) {
        this.finish(key, entry)
      }
    }
    return true
  }

  clear(): void {
    this.open.clear()
  }

  private finish(key: string, entry: Entry): void {
    this.open.delete(key)
    const subject: AgentJournalUrlApprovalSubject = {
      ...entry.subject,
      completedAt: entry.completedAt
    }
    this.sink.tryReviseResolvedItemAndPublish?.(
      entry.reservedBytes,
      { kind: 'approval-subject', identity: entry.identity, subject },
      { lifecycle: true, turnScope: entry.turnScope }
    )
  }
}
