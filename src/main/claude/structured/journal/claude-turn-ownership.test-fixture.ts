import { expect } from 'vitest'
import { claudeTurnLifecycleIdentity } from '../turns/claude-turn-lifecycle-item'
import { agentSessionSendBodyFingerprint } from '../../../../shared/agent-session/requests/structured-agent-session-send-mutation'
import { ensureAgentSessionAttachmentClaimTables } from '../../../native-chat/agent-session-attachments/agent-session-attachment-claims'
import { runJournalTransaction } from '../../../native-chat/agent-session-journal/database/journal-database'
import { applyJournalDomainDispatch } from '../../../native-chat/agent-session-journal/journal-domain-dispatch'
import { migrateJournalDomainSchema } from '../../../native-chat/agent-session-journal/journal-domain-schema'
import { journalDomainSubmission } from '../../../native-chat/agent-session-journal/journal-domain-status-inputs'
import { applyJournalDomainSubmission } from '../../../native-chat/agent-session-journal/journal-domain-submission-admission'
import { journalVisibleItem } from '../../../native-chat/agent-session-journal/journal-sql-item-reads'
import { JournalSqlScope } from '../../../native-chat/agent-session-journal/journal-sql-scope'
import { runJournalSqlSteps } from '../../../native-chat/agent-session-journal/journal-sql-steps'
import type { JournalWriterStep } from '../../../native-chat/agent-session-journal/writing/journal-writer-step'
import Database from '../../../sqlite/sync-database'
import { agentJournalItemKey } from '../../../../shared/agent-session/journal/agent-session-journal-item-key'
import type { StructuredAgentSessionEventSink } from '../../../native-chat/agent-session-wire/journal-ingress/structured-agent-session-event-sink'
import {
  chatIdentity,
  groupPrompt,
  openHarness,
  SESSION
} from './claude-steer-handoff.test-fixture'

export function openStoredHarness() {
  const db = new Database(':memory:')
  const target = { sessionId: 'chat-1', epoch: 'epoch', ownerToken: 'owner' }
  const scope = new JournalSqlScope(db, target.sessionId, target.epoch)
  const body = groupPrompt()
  let savedAt = 10_000
  const write = (step: JournalWriterStep) => {
    const result = runJournalTransaction(db, () =>
      runJournalSqlSteps(db, { target, operation: { kind: 'steps', steps: [step] } }, savedAt++)
    )
    expect(result.value.failure).toBeUndefined()
    return { accepted: true as const }
  }
  const sink: StructuredAgentSessionEventSink = {
    appendItem: (identity, body, options) => {
      write({
        kind: 'item',
        identity,
        body,
        options: { ...options, fence: 1 },
        reservedBytes: 8192
      })
    },
    tryReviseResolvedItem: (reservedBytes, resolution, options) =>
      write({
        kind: 'resolved-item',
        reservedBytes,
        resolution,
        options: { ...options, fence: 1 }
      }),
    appendTombstone: () => {},
    publish: () => {}
  }
  const h = openHarness({
    sink,
    onReceipt: (settlement) => {
      runJournalTransaction(db, () =>
        applyJournalDomainDispatch(
          db,
          target,
          {
            kind: 'late-dispatch',
            input:
              'providerIdentity' in settlement
                ? { ...settlement, fence: 1, state: 'accepted' }
                : { ...settlement, fence: 1 }
          },
          savedAt++
        )
      )
    }
  })
  migrateJournalDomainSchema(db)
  ensureAgentSessionAttachmentClaimTables(db)
  db.prepare(`INSERT INTO journal_chat_state(session_id,workspace_id,epoch,last_sequence,highest_fence)
  VALUES('chat-1','workspace-1','epoch',0,1)`).run()
  const admit = (clientMessageId: string) => {
    runJournalTransaction(db, () =>
      applyJournalDomainSubmission(
        db,
        '',
        target,
        {
          kind: 'submission',
          input: {
            clientMessageId,
            body,
            payloadFingerprint: agentSessionSendBodyFingerprint(target.sessionId, body),
            fence: 1,
            origin: 'client',
            source: { kind: 'user' },
            handoverRecorded: true
          }
        },
        { identity: chatIdentity },
        savedAt++
      )
    )
  }
  return {
    ...h,
    sink,
    scope,
    admit,
    turn: (turnId: string) =>
      journalVisibleItem(
        db,
        scope.prefix,
        agentJournalItemKey(claudeTurnLifecycleIdentity(SESSION, turnId))
      ),
    submission: (clientMessageId: string) => journalDomainSubmission(scope, clientMessageId),
    close: async () => {
      await h.adapter.closeAll()
      db.close()
    }
  }
}
