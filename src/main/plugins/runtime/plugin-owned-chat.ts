import {
  isOrcaSessionId,
  type OrcaSessionId
} from '../../../shared/agent-session/identity/orca-session-address'
import { isBotGroupMemberSession } from '../../../shared/bots/bot-group'
import { botOfHomeWorkspace } from '../../../shared/bots/workspaces/bot-homes'
import { isBotBackgroundRun } from '../../bots/automations/bot-background-run-records'
import { chatPersonOf } from '../../bots/team-share/chat-tab-person'
import type { StructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-host'
import { getStructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { canonicalOrcaSessionId } from '../../runtime/orchestration/addressing/session-lineage/canonical-orca-session-id'
import {
  readAgentSessionRecordStore,
  resolveLineageRunningSession,
  type AgentSessionRecordReader,
  type LineageRunningSession
} from '../../runtime/orchestration/addressing/session-lineage/structured-session-lineage'
import { PluginHostCallError } from '../workers/host-api/plugin-host-call-scope'

export type PluginOwnedChat = {
  host: StructuredAgentSessionHost
  store: AgentSessionRecordReader
  /** The session running the conversation now: a cleared chat runs in a newer one. */
  sessionId: OrcaSessionId
  rootId: OrcaSessionId
  record: Extract<LineageRunningSession, { kind: 'here' }>['record']
}

/** The owner's own chat on this computer, or null for anything a plugin may not act on: plugin calls
 *  run with the owner's authority, so whose chat it is must be asked here. */
export function pluginOwnedChat(
  runtime: OrcaRuntimeService,
  chatId: string
): PluginOwnedChat | null {
  const host = getStructuredAgentSessionHost()
  const store = readAgentSessionRecordStore()
  if (!host || !store || host.deps.store.readOnly || !isOrcaSessionId(chatId)) {
    return null
  }
  const running = resolveLineageRunningSession(store, chatId)
  if (running.kind !== 'here' || !isOrcaSessionId(running.sessionId)) {
    return null
  }
  const { sessionId, record } = running
  const rootId = canonicalOrcaSessionId(sessionId, store)
  const bots = runtime.bots.list()
  if (
    botOfHomeWorkspace(bots, record.location.workspaceId) ||
    isBotBackgroundRun(runtime.lookAround, record) ||
    isBotGroupMemberSession(sessionId) ||
    isBotGroupMemberSession(rootId)
  ) {
    return null
  }
  const { starter, tab } = chatPersonOf(runtime, bots, sessionId)
  const owners = [starter, tab, ...runtime.chatTabPeople(sessionId)]
  return owners.every((person) => person === 'owner')
    ? { host, store, sessionId, rootId, record }
    : null
}

/** One answer for every chat a plugin may not act on, so it cannot tell which ones exist. */
export function pluginChatUnavailable(): PluginHostCallError {
  return new PluginHostCallError('action_failed', 'no chat this plugin can use has this id')
}
