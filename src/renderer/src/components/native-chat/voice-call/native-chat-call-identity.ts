import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { parseExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import { ORCA_AGENT_SESSION_TOOL_TOKEN_ENV } from '../../../../../shared/agent-session/lifecycle/launch/agent-session-caller-env'

/**
 * A token this host issued for the chat, for its call's terminal: Orca's CLI trades it back for the
 * chat's identity, so the call's `orca` commands act as the chat. A terminal never inherits a chat's
 * identity; without one the call acts as the owner's own terminal. Only a chat this app runs gets
 * one; null when the host refuses (a bot whose token ended, a chat not live here).
 */
export async function issueChatCallIdentity(
  sessionId: string,
  executionHostScope: string
): Promise<string | null> {
  if (parseExecutionHostId(executionHostScope)?.kind !== 'local') {
    return null
  }
  try {
    const { token } = await callRuntimeRpc<{ token: string | null }>(
      { kind: 'local' },
      'agentSession.chatCallToken',
      { sessionId }
    )
    return token
  } catch (error) {
    console.warn('[voice-call] The call could not take its chat identity', error)
    return null
  }
}

/** Only the call's terminal gets it. */
export function chatCallIdentityEnv(token: string): Record<string, string> {
  return { [ORCA_AGENT_SESSION_TOOL_TOKEN_ENV]: token }
}

/** The call is over: its token names no one from now on. */
export function endChatCallIdentity(sessionId: string, token: string): void {
  void callRuntimeRpc({ kind: 'local' }, 'agentSession.endChatCallToken', {
    sessionId,
    token
  }).catch((error: unknown) => {
    console.warn('[voice-call] Could not end the call identity', error)
  })
}
