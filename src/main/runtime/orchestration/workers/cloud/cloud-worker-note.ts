import {
  cloudChatAgentFor,
  cloudChatProvider
} from '../../../../../shared/agent-launch/cloud/cloud-chat-agent'
import type { AgentJournalMessageItem } from '../../../../../shared/agent-session/journal/agent-session-journal-types'
import type { AgentSessionRecord } from '../../../../../shared/agent-session/lifecycle/agent-session-record'
import { supportsCloudChatLocation } from '../../../../cloud-chat/launch/cloud-chat-bridge-launch'
import { getStructuredAgentSessionHost } from '../../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import type { OrchestrationDb } from '../../db/orchestration-db'
import { localOrchestrationCliCommand } from '../launch/orchestration-cli-command'
import { cloudWorkersBlock } from './cloud-worker-admission'

/** Said with each message a person sends while cloud workers are on for the chat, and not at all
 *  otherwise, so turning them off mid-chat needs no taking back. */
export function cloudWorkerNote(
  chat: AgentSessionRecord | null | undefined,
  enabledByDefault: boolean,
  db: OrchestrationDb | null
): string | null {
  const agent = chat && cloudChatAgentFor(chat.provider)
  if (
    !agent ||
    !supportsCloudChatLocation(chat.location) ||
    cloudWorkersBlock(chat, enabledByDefault, db)
  ) {
    return null
  }
  const { label, returnsChanges } = cloudChatProvider(agent)
  const cli = localOrchestrationCliCommand()
  return `[Orca: cloud workers are on for this message. If it needs a self-contained task that would take over about 10 minutes, or heavy CPU, memory or disk, and that can be done from the last pushed commit, start it in ${label} without asking: \`${cli} orchestration worker-start --environment local --cloud "<why, for the person>" --spec "<task>"\`. ${
    returnsChanges
      ? ''
      : `Only text comes back from ${label}, so do tasks that change files here and say why. `
  }Do everything else here. Before the first one, read \`${cli} skills get orchestration --reference cloud-workers\`.]`
}

type Mentions = (sessionId: string, message: AgentJournalMessageItem) => Promise<string | null>

/** The host's own per-message notes with this one after them. */
export function withCloudWorkerNote<T extends { mentions?: Mentions }>(
  turnContext: T,
  enabledByDefault: () => boolean,
  db: () => OrchestrationDb | null
): T {
  return {
    ...turnContext,
    mentions: async (sessionId: string, message: AgentJournalMessageItem) => {
      const named = await turnContext.mentions?.(sessionId, message).catch(() => null)
      const chat = getStructuredAgentSessionHost()?.deps.store.getRecord(sessionId)
      const note = cloudWorkerNote(chat, enabledByDefault(), db())
      return [named, note].filter(Boolean).join('\n\n') || null
    }
  }
}
