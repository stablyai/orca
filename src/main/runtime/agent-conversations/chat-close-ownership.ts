import type { ChatCloseSkipReason } from '../../../shared/agent-conversations/agent-chat-close-result'
import type { OrcaSessionId } from '../../../shared/agent-session/identity/orca-session-address'
import type { AgentSessionConversationView } from '../../../shared/agent-session/lifecycle/leases/agent-session-conversation-view'
import { isBotBackgroundRun } from '../../bots/bot-background-run-records'
import { botOfSession } from '../../bots/bot-session-tabs'
import type { StructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-host'
import type { OrcaRuntimeService } from '../orca-runtime'
import { workerKeepOpenReason } from '../orchestration/terminal-authority/release/worker-terminal-ownership'
import { structuredWorkerProcessIncarnation } from '../orchestration/terminal-authority/structured-sessions/structured-worker-identity'

export function chatCloseOwnership(
  runtime: Pick<OrcaRuntimeService, 'bots' | 'getLoadedOrchestrationDb' | 'lookAround'>,
  host: StructuredAgentSessionHost,
  root: OrcaSessionId,
  record: AgentSessionConversationView,
  botId: string | null
): ChatCloseSkipReason | 'bot_chat' | 'worker' {
  const db = runtime.getLoadedOrchestrationDb()
  if (!db) {
    return 'unverified'
  }
  const resource = db.getWorkerTerminalResourceByProcessIncarnation(
    structuredWorkerProcessIncarnation(root)
  )
  if (!resource) {
    if (db.hasRecordedStructuredWorkerSession(root, structuredWorkerProcessIncarnation(root))) {
      return 'unverified'
    }
    const bot = botOfSession(runtime.bots, record.sessionId, host)
    if (!bot || isBotBackgroundRun(runtime.lookAround, record)) {
      return 'user_opened'
    }
    return botId && botId !== bot.id ? 'foreign_bot' : 'bot_chat'
  }
  if (workerKeepOpenReason(resource) || resource.ownership_state === 'user_owned') {
    return 'kept_open'
  }
  // An owned worker still receives direct mail through its tab, so only a released one is retired.
  if (resource.release_state !== 'released') {
    return 'kept_open'
  }
  const owner = db.getDispatchContextById(resource.owner_dispatch_id)
  if (
    (resource.ownership_state !== 'owned' && resource.ownership_state !== 'released') ||
    resource.worktree_id !== record.location.workspaceId ||
    !owner ||
    owner.assignee_orca_session_id !== root ||
    owner.status === 'pending' ||
    owner.status === 'dispatched'
  ) {
    return 'unverified'
  }
  if (botId) {
    const origin = db.getDispatchContextById(resource.origin_dispatch_id)
    const belongsToBot = (creator: OrcaSessionId | null | undefined) =>
      creator && botOfSession(runtime.bots, creator, host)?.id === botId
    if (
      !belongsToBot(origin?.creator_orca_session_id) ||
      !belongsToBot(owner.creator_orca_session_id)
    ) {
      return 'foreign_bot'
    }
  }
  return 'worker'
}
