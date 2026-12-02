import type { ChatCloseSkipReason } from '../../../shared/agent-conversations/agent-chat-close-result'
import type { OrcaSessionId } from '../../../shared/agent-session/identity/orca-session-address'
import { botOfSession } from '../../bots/bot-session-tabs'
import type { StructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-host'
import type { OrcaRuntimeService } from '../orca-runtime'
import { isUserKeptWorkerTerminal } from '../orchestration/terminal-authority/release/worker-terminal-ownership'
import { structuredWorkerProcessIncarnation } from '../orchestration/terminal-authority/structured-sessions/structured-worker-identity'

export function workerChatCloseProtection(
  runtime: Pick<OrcaRuntimeService, 'bots' | 'getLoadedOrchestrationDb'>,
  host: StructuredAgentSessionHost,
  root: OrcaSessionId,
  workspaceId: string,
  botId: string | null
): ChatCloseSkipReason | null {
  const db = runtime.getLoadedOrchestrationDb()
  if (!db) {
    return 'unverified'
  }
  const resource = db.getWorkerTerminalResourceByProcessIncarnation(
    structuredWorkerProcessIncarnation(root)
  )
  if (!resource) {
    return 'user_opened'
  }
  if (isUserKeptWorkerTerminal(resource) || resource.ownership_state === 'user_owned') {
    return 'kept_open'
  }
  const owner = db.getDispatchContextById(resource.owner_dispatch_id)
  if (
    (resource.ownership_state !== 'owned' && resource.ownership_state !== 'released') ||
    resource.worktree_id !== workspaceId ||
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
  return null
}
