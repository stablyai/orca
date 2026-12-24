// Journal row construction, guarded turn-scoped writes, and durable lookup for deferred permission notices.

import type { AgentChatPermissionChoice } from '../../../../shared/agent-launch/permissions/agent-chat-permission-mode'
import { agentJournalItemKey } from '../../../../shared/agent-session/journal/agent-session-journal-item-key'
import type {
  AgentJournalPlainStatusItem,
  AgentJournalRenderItem
} from '../../../../shared/agent-session/journal/agent-session-journal-types'
import { AGENT_SESSION_TURN_NOTICE_PRESENTATION } from '../../../../shared/agent-session/journal/agent-session-turn-notice'
import { readAgentJournalTurn } from '../../../../shared/agent-session/lifecycle/records/agent-session-turn-record'
import {
  AGENT_PERMISSION_NEXT_MESSAGE_FRAME_KIND,
  agentPermissionNextMessageText,
  readAgentPermissionNextMessageFrame,
  type AgentPermissionNextMessageNotice
} from '../../../../shared/native-chat/transcript/notices/agent-permission-next-message-notice'
import {
  boundPayload,
  PROVIDER_FRAME_PAYLOAD_LIMITS
} from '../../agent-session-journal/item-lifecycle/journal-payload-bounds'
import type { AgentSessionJournal } from '../../agent-session-journal/store/journal-store'
import type { JournalSqlStoreOperation } from '../../agent-session-journal/store/journal-sql-store'
import { restoreJournalSqlFailure } from '../../agent-session-journal/sql-writer/journal-sql-failure'
import type { JournalStepsResult } from '../../agent-session-journal/writing/journal-writer-step'
import { estimateStructuredAgentSessionItemBytes } from '../journal-ingress/structured-agent-session-event-sink-estimate'

export type ActivePermissionTurn = { item: AgentJournalRenderItem; turnId: string }

export const turnPermissionNoticeId = (turnItemId: string): string =>
  `permission-next-message:${turnItemId}`

export function permissionNextMessageRow(
  notice: AgentPermissionNextMessageNotice
): AgentJournalPlainStatusItem {
  return {
    kind: 'status',
    text: agentPermissionNextMessageText(notice),
    tone: 'notice',
    presentation: AGENT_SESSION_TURN_NOTICE_PRESENTATION,
    providerFrame: {
      provider: 'orca',
      kind: AGENT_PERMISSION_NEXT_MESSAGE_FRAME_KIND,
      payload: boundPayload(JSON.stringify(notice), PROVIDER_FRAME_PAYLOAD_LIMITS)
    }
  }
}

export async function hasDurablePermissionNotice(
  journal: AgentSessionJournal,
  clientMessageId: string
): Promise<boolean> {
  const body = await journal.reads.itemBody(
    agentJournalItemKey({ provider: 'orca', clientMessageId })
  )
  return body?.kind === 'status' && readAgentPermissionNextMessageFrame(body.providerFrame) !== null
}

export async function removePermissionNotice(
  journal: AgentSessionJournal,
  clientMessageId: string,
  fence: number
): Promise<void> {
  await journal.appendTombstone({ provider: 'orca', clientMessageId }, { fence })
}

export async function writeGuardedPermissionNotice(input: {
  journal: AgentSessionJournal
  fence: number
  mode: AgentChatPermissionChoice
  provider: string
  clientMessageId: string
  activeTurn: ActivePermissionTurn
  stillValid: () => boolean
}): Promise<boolean> {
  const identity = { provider: 'orca' as const, clientMessageId: input.clientMessageId }
  const body = permissionNextMessageRow({ mode: input.mode, agent: input.provider })
  const turnScope = { kind: 'turn' as const, turnItemId: input.activeTurn.item.itemId }
  const operation: Extract<JournalSqlStoreOperation, { kind: 'steps' }> = {
    kind: 'steps',
    steps: [
      {
        kind: 'item',
        identity,
        body,
        reservedBytes: estimateStructuredAgentSessionItemBytes(identity, body),
        options: { fence: input.fence, turnScope }
      }
    ]
  }
  const commit = await input.journal.write(operation, async () => {
    if (!input.stillValid()) {
      operation.dropped = true
      return {}
    }
    const turnBody = readAgentJournalTurn(
      (await input.journal.reads.itemBody(input.activeTurn.item.itemId)) ?? undefined
    )
    if (turnBody?.state !== 'running' || !input.stillValid()) {
      operation.dropped = true
    }
    return {}
  })
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: steps command returns JournalStepsResult.
  const result = commit.value as JournalStepsResult
  if (result.failure) {
    throw restoreJournalSqlFailure(result.failure)
  }
  return result.outcomes[0]?.kind === 'committed'
}
