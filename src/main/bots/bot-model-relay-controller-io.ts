import { errorMessage } from '#shared/errors/error-message'
import { AGENT_JOURNAL_THREAD_SCOPE } from '#shared/agent-session/journal/agent-session-journal-types'
import type { AgentJournalMessageItem } from '#shared/agent-session/journal/agent-session-journal-types'
import {
  agentSessionSendBodyFingerprint,
  structuredAgentSessionMessageSendMutation,
  type StructuredAgentSessionTargetSelection
} from '#shared/agent-session/requests/structured-agent-session-send-mutation'
import type { StructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-host'
import type { Bot } from '#shared/bot-types'
import { botLaunchSeedOptions } from '#shared/bots/chats/bot-launch'
import { MODEL_RELAY_CONTINUE_MESSAGE, type RelaySlotSetup } from '#shared/bots/bot-model-relay'
import {
  RELAY_CALLER,
  refusalDetail,
  relayContinuationOperationId,
  type RelayContinuationSend
} from './bot-model-relay-controller-support'

export async function sendRelayContinuation(
  host: StructuredAgentSessionHost | null,
  warn: (message: string, error?: unknown) => void,
  args: {
    bot: Bot
    sessionId: string
    failedTurnId: string
    failedItemId?: string
    target: RelaySlotSetup
    at: number
  }
): Promise<{ kind: 'ok'; send: RelayContinuationSend } | { kind: 'refused'; detail: string }> {
  if (!host) {
    return { kind: 'refused', detail: 'host unavailable' }
  }
  const record = host.deps.store.getRecord(args.sessionId)
  if (!record) {
    return { kind: 'refused', detail: 'chat not found' }
  }
  let originalBody: AgentJournalMessageItem | null = null
  try {
    const reads = await host.journalReads(args.sessionId)
    const item = await reads.item(args.failedItemId ?? args.failedTurnId)
    if (item?.body.kind === 'message' && item.body.role === 'user' && !item.body.command) {
      originalBody = item.body
    }
  } catch (error) {
    warn('reading failed turn body failed', error)
  }
  const isRefusedSend = originalBody !== null
  const body: AgentJournalMessageItem = originalBody ?? {
    kind: 'message',
    role: 'user',
    blocks: [{ type: 'text', text: MODEL_RELAY_CONTINUE_MESSAGE }]
  }
  const seed = botLaunchSeedOptions(args.target.launch)
  const targetSelection: StructuredAgentSessionTargetSelection = {
    agent: args.target.agent,
    ...(seed ? { options: seed } : {}),
    source: 'model-relay'
  }
  const clientOperationId = relayContinuationOperationId(
    args.bot.id,
    args.sessionId,
    args.failedTurnId,
    args.target.slot,
    args.at
  )
  const mutation = structuredAgentSessionMessageSendMutation({
    sessionId: args.sessionId,
    clientOperationId,
    expectedRuntimeFence: record.lease.runtimeFence,
    body,
    targetSelection,
    ...(isRefusedSend
      ? {}
      : { failedTurnContinuationOfTurnItemId: args.failedItemId ?? args.failedTurnId })
  })
  try {
    const result = await host.send(RELAY_CALLER, { ...mutation, continuation: true })
    if (!result.ok) {
      return { kind: 'refused', detail: refusalDetail(result.refusal) }
    }
    return {
      kind: 'ok',
      send: {
        sessionId: args.sessionId,
        botId: args.bot.id,
        clientMessageId: clientOperationId,
        fingerprint: agentSessionSendBodyFingerprint(args.sessionId, body),
        targetSlot: args.target.slot,
        failedTurnId: args.failedTurnId
      }
    }
  } catch (error) {
    warn('relay continuation send failed', error)
    return {
      kind: 'refused',
      detail: errorMessage(error).slice(0, 200)
    }
  }
}

export async function appendRelayAuditRow(
  host: StructuredAgentSessionHost,
  warn: (message: string, error?: unknown) => void,
  sessionId: string,
  clientMessageId: string,
  text: string,
  tone?: 'warning'
): Promise<void> {
  try {
    const record = host.deps.store.getRecord(sessionId)
    if (!record) {
      return
    }
    const { journal } = await host.conversation(sessionId)
    await journal.appendItem(
      { provider: 'orca', clientMessageId },
      { kind: 'status', text, ...(tone ? { tone } : {}) },
      { fence: record.lease.runtimeFence, turnScope: AGENT_JOURNAL_THREAD_SCOPE }
    )
  } catch (error) {
    warn('writing model relay audit row failed', error)
  }
}
