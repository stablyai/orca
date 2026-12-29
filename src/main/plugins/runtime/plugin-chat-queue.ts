import { isOrcaSessionId } from '#shared/agent-session/identity/orca-session-address'
import { chatPaneKeySessionId } from '#shared/agent-session/view/chat-pane-address'
import { isBotGroupMemberSession } from '#shared/bots/groups/bot-group'
import { isPersonWorkspaceKey } from '#shared/workspace/identity/person-workspace-key'
import type { PluginHostResult } from '#shared/plugins/workers/plugin-host-api'
import type { StructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-host'
import { isOwnerWorkSession, type WorkPersonSources } from '../../bots/team-share/work-person'
import {
  getStructuredAgentSessionHost,
  onStructuredAgentSessionHostChanged
} from '../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { canonicalOrcaSessionId } from '../../runtime/orchestration/addressing/session-lineage/canonical-orca-session-id'
import {
  conversationRecordReader,
  resolveLineageRunningSession
} from '../../runtime/orchestration/addressing/session-lineage/structured-session-lineage'
import type { ChatHostRuntime } from '../../runtime/session-tabs/chat/structured-chat-host-contract'
import type { PluginService } from '../plugin-service'
import type { PluginAgentStatusRow } from '../workers/host-api/plugin-workspace-projection'

function openChat(people: WorkPersonSources, host: StructuredAgentSessionHost, id: string) {
  if (!isOrcaSessionId(id)) {
    return null
  }
  const { store, sessionMembershipCurrent, isBotHome, isReadOnlySession, teammateListsChat } =
    host.deps
  const records = conversationRecordReader(store)
  const orcaSessionId = canonicalOrcaSessionId(id, records)
  const live = resolveLineageRunningSession(records, orcaSessionId)
  if (
    live.kind !== 'here' ||
    live.record.ownerObservation.claimStatus === 'conflicted' ||
    !live.lineage.includes(id) ||
    !store.isSessionTabVisible(live.sessionId) ||
    sessionMembershipCurrent?.(live.sessionId) === false ||
    isReadOnlySession?.(live.sessionId)
  ) {
    return null
  }
  const { workspaceId } = live.record.location
  if (
    isPersonWorkspaceKey(workspaceId) ||
    isBotGroupMemberSession(live.sessionId) ||
    isBotHome?.(workspaceId) ||
    teammateListsChat?.(live.sessionId, workspaceId) ||
    !isOwnerWorkSession(people, live.sessionId)
  ) {
    return null
  }
  return { orcaSessionId, sessionId: live.sessionId, workspaceId }
}

export function pluginQueueIdForAgent(
  people: WorkPersonSources,
  row: PluginAgentStatusRow
): string | undefined {
  if (!row.structuredHost || row.connectionId !== null || row.restoredUnconfirmed) {
    return undefined
  }
  const sessionId = chatPaneKeySessionId(row.paneKey)
  const host = getStructuredAgentSessionHost()
  if (!sessionId || !host) {
    return undefined
  }
  const chat = openChat(people, host, sessionId)
  return chat?.sessionId === sessionId && chat.workspaceId === row.worktreeId
    ? chat.orcaSessionId
    : undefined
}

export async function readPluginChatQueue(
  runtime: ChatHostRuntime & WorkPersonSources,
  id: string
): Promise<PluginHostResult<'chat.queue.list'>> {
  if (!getStructuredAgentSessionHost()) {
    await runtime.parts.chatHost.ensureStructuredAgentSessionHost()
  }
  const host = getStructuredAgentSessionHost()
  const target = host && openChat(runtime, host, id)
  if (!host || !target || target.orcaSessionId !== id) {
    throw new Error('chat queue is unavailable')
  }
  const [{ journal }, { projectPluginQueue }] = await Promise.all([
    host.conversation(target.sessionId),
    import('./plugin-queue-projection')
  ])
  const cards = await journal.queuedMessages.list()
  if (
    host !== getStructuredAgentSessionHost() ||
    openChat(runtime, host, id)?.sessionId !== target.sessionId
  ) {
    throw new Error('chat queue changed during the read')
  }
  return projectPluginQueue(cards)
}

export function watchPluginChatQueues(
  people: WorkPersonSources,
  service: Pick<PluginService, 'wantsEvent' | 'emitEvent'>
): () => void {
  let unsubscribe: (() => void) | undefined
  const bind = () => {
    unsubscribe?.()
    const host = getStructuredAgentSessionHost()
    unsubscribe = host?.reads.observeQueueChanges((sessionId) => {
      if (!service.wantsEvent('chat.queue.changed')) {
        return
      }
      const chat = openChat(people, host, sessionId)
      if (chat?.sessionId === sessionId) {
        service.emitEvent('chat.queue.changed', { orcaSessionId: chat.orcaSessionId })
      }
    })
  }
  const stop = onStructuredAgentSessionHostChanged(bind)
  bind()
  return () => {
    stop()
    unsubscribe?.()
  }
}
