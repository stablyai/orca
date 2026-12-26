import { agentJournalItemKey } from '../../../../shared/agent-session/journal/agent-session-journal-item-key'
import type { AgentJournalRenderItem } from '../../../../shared/agent-session/journal/agent-session-journal-types'
import type { AgentType } from '../../../../shared/agent-status/contracts/agent-status-types'
import { createLegacyProviderTimelineIdentityScheme } from '../../agent-session-timeline/provider-timeline-identity'
import { providerKey } from '../../agent-session-timeline/provider-timeline-rows'
import { readJournalStoredItem } from '../items/journal-stored-output-rows'
import type { JournalSqlScope } from '../chat-reads/journal-sql-scope'

const MAX_EXPIRED_TASK_ROWS = 128

export type JournalAcpBackgroundTasksRead = {
  kind: 'acp-background-tasks'
  agent: AgentType
  namespace: string
  thread: string
}

/**
 * Expired ACP background-task rows for one provider thread, found by their key prefix so a kept
 * reattach can accept a late terminal receipt without walking the chat's history.
 */
export function readJournalDomainAcpBackgroundTasks(
  scope: JournalSqlScope,
  operation: JournalAcpBackgroundTasksRead
): AgentJournalRenderItem[] {
  const { db, prefix } = scope
  const scheme = createLegacyProviderTimelineIdentityScheme({
    agent: operation.agent,
    sessionId: scope.sessionId
  })
  const keyPrefix = agentJournalItemKey(
    scheme.item({
      namespace: operation.namespace,
      family: 'item',
      key: providerKey('background-task:'),
      thread: operation.thread
    })
  )
  const last = keyPrefix.charCodeAt(keyPrefix.length - 1)
  const keyEnd = `${keyPrefix.slice(0, -1)}${String.fromCharCode(last + 1)}`
  // `+sequence` keeps SQLite on the key range; ordering by a position index reads the whole chat.
  return db
    .prepare(
      `SELECT payload_json FROM journal_items
      WHERE session_id=? AND epoch=? AND hidden=0 AND item_id>=? AND item_id<?
        AND kind='message'
        AND EXISTS (
          SELECT 1 FROM json_each(payload_json,'$.body.blocks') block
          WHERE json_extract(block.value,'$.type')='background-task'
            AND json_extract(block.value,'$.state')='unverifiable'
        )
      ORDER BY +sequence DESC, sequence_index DESC, ordinal DESC
      LIMIT ?`
    )
    .all(...prefix, keyPrefix, keyEnd, MAX_EXPIRED_TASK_ROWS)
    .map((row) => readJournalStoredItem(db, prefix, scope.examined(row).payload_json))
}
