import type { AiVaultSession } from '../../../src/shared/ai-vault/contracts/ai-vault-types'
import type { StructuredSessionOpenFailure } from '../../../src/shared/agent-session/view/open-structured-agent-session'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'
import { structuredAgentSupportProbe } from '../session/native-chat/agent-session/mobile-structured-create-operations'
import { resumeMobileStructuredAgentSession } from '../session/native-chat/agent-session/mobile-structured-agent-session-launch'
import {
  openMobileStructuredSession,
  mobileStructuredSessionHref
} from '../session/native-chat/agent-session/open-mobile-structured-session'

/** A history row with no Orca tab yet can join its thread on an opted-in host. */
export async function resumeMobileExternalCodexChat(
  client: RpcClient,
  worktreeId: string,
  session: AiVaultSession,
  assertCurrent: () => void
): Promise<string | null> {
  if (session.agent !== 'codex' || !session.sessionId) {
    return null
  }
  const reply = await structuredAgentSupportProbe.request(client, {
    worktree: `id:${worktreeId}`,
    agent: 'codex',
    resumeFrom: { providerSessionId: session.sessionId }
  })
  assertCurrent()
  if (
    !reply.ok ||
    typeof reply.result !== 'object' ||
    !reply.result ||
    !('externalCodex' in reply.result) ||
    reply.result.externalCodex !== true
  ) {
    return null
  }
  const result = await resumeMobileStructuredAgentSession(client, worktreeId, 'codex', {
    providerSessionId: session.sessionId
  })
  assertCurrent()
  if (result.kind !== 'created') {
    throw new Error(result.message)
  }
  return result.sessionId
}

/** Consume native opens and ambiguous failures; only an explicit pre-effect refusal resumes in a terminal. */
export async function openMobileAgentHistoryChat(args: {
  client: RpcClient
  session: AiVaultSession
  hostId: string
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
    args.opened(mobileStructuredSessionHref(args.hostId, result.target))
  } else if (
    result.kind === 'failed' &&
    result.failure.reason === 'unsupported' &&
    result.failure.beforeEffects
  ) {
    return false
  } else if (result.kind !== 'superseded') {
    const failure: StructuredSessionOpenFailure | undefined =
      result.kind === 'failed' ? result.failure : undefined
    args.failed(failure?.reason ?? 'unknown', failure?.workspaceKind)
  }
  return true
}
