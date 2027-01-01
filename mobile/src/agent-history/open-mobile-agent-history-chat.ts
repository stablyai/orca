import type { AiVaultSession } from '../../../src/shared/ai-vault/contracts/ai-vault-types'
import type { StructuredSessionOpenFailure } from '../../../src/shared/agent-session/view/open-structured-agent-session'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'
import { isBotGroupMemberSession } from '../../../src/shared/bots/groups/bot-group'
import { botGroupRouteHref } from '../bots/bot-group-room-host'
import {
  openMobileStructuredSession,
  mobileStructuredSessionHref
} from '../session/native-chat/agent-session/open-mobile-structured-session'

/** Consume native opens and ambiguous failures; only an explicit pre-effect refusal resumes in a terminal. */
export async function openMobileAgentHistoryChat(args: {
  client: RpcClient
  session: AiVaultSession
  hostId: string
  workspaceName: (worktreeId: string) => string | null
  assertCurrentOwner: () => void
  opened: (href: string) => void
  failed: (
    reason: StructuredSessionOpenFailure['reason'],
    workspaceKind?: StructuredSessionOpenFailure['workspaceKind']
  ) => void
}): Promise<boolean> {
  const { session, assertCurrentOwner } = args
  if (!session.structuredSession) {
    return false
  }
  const result = await openMobileStructuredSession({
    client: args.client,
    source: { kind: 'history', structuredSession: session.structuredSession, agent: session.agent },
    current: () => {
      try {
        assertCurrentOwner()
        return true
      } catch {
        return false
      }
    }
  })
  assertCurrentOwner()
  if (result.kind === 'opened') {
    const name = args.workspaceName(result.target.worktreeId)
    args.opened(mobileStructuredSessionHref(args.hostId, result.target, name))
  } else if (result.kind === 'room') {
    // The caller's router adds this route's server, as for a chat's own route.
    args.opened(botGroupRouteHref(args.hostId, result.groupId, undefined, result.threadId))
  } else if (
    result.kind === 'failed' &&
    result.failure.reason === 'unsupported' &&
    result.failure.beforeEffects &&
    // A group member is answered only in its room, so it never resumes in a terminal.
    !isBotGroupMemberSession(session.structuredSession.sessionId)
  ) {
    return false
  } else if (result.kind !== 'superseded') {
    const failure: StructuredSessionOpenFailure | undefined =
      result.kind === 'failed' ? result.failure : undefined
    args.failed(failure?.reason ?? 'unknown', failure?.workspaceKind)
  }
  return true
}
