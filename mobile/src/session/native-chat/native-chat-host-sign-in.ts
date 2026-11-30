import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import { isRpcDeliveryUnknown } from '../../transport/rpc/rpc-delivery-ambiguity'
import type { AgentSessionAccountKind } from '../../../../src/shared/agent-session/failures/agent-session-availability'
import { agentSignInErrorKind } from '../../../../src/shared/agent-session/lifecycle/launch/agent-sign-in-contract'
import { signInErrorCopy } from './native-chat-sign-in-error-copy'

export type MobileHostSignIn =
  | { outcome: 'pane'; tabId: string; leafId: string }
  | { outcome: 'terminal' }
  | { outcome: 'failed'; message: string }

const SIGN_IN_TIMEOUT_MS = 20_000

function readReply(value: unknown): MobileHostSignIn {
  if (typeof value === 'object' && value !== null && 'outcome' in value) {
    if (value.outcome === 'terminal') {
      return { outcome: 'terminal' }
    }
    if (
      'tabId' in value &&
      typeof value.tabId === 'string' &&
      'leafId' in value &&
      typeof value.leafId === 'string'
    ) {
      return { outcome: 'pane', tabId: value.tabId, leafId: value.leafId }
    }
  }
  return {
    outcome: 'failed',
    message: signInErrorCopy('unsupported')
  }
}

/** Asks the chat's host to sign the agent in as its chat would, in a host-owned pane. A lost
 *  reply is retried as a lookup only, so it can never start a second login. */
export async function requestHostSignIn(
  client: RpcClient,
  input: { worktreeId: string; agent: string; account: AgentSessionAccountKind | undefined }
): Promise<MobileHostSignIn> {
  const params = {
    worktree: `id:${input.worktreeId}`,
    agent: input.agent,
    ...(input.account ? { account: input.account } : {}),
    remote: true,
    mutationId: `mobile-sign-in:${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`
  }
  const send = async (retry: boolean): Promise<MobileHostSignIn> => {
    const response = await client.sendRequest(
      'terminal.signInAgent',
      retry ? { ...params, retry: true } : params,
      { timeoutMs: SIGN_IN_TIMEOUT_MS, budgetSpansConnect: true }
    )
    if (!response.ok) {
      const kind = agentSignInErrorKind(response.error.message)
      return { outcome: 'failed', message: kind ? signInErrorCopy(kind) : response.error.message }
    }
    return readReply(response.result)
  }
  try {
    return await send(false)
  } catch (error) {
    if (!isRpcDeliveryUnknown(error)) {
      return { outcome: 'failed', message: error instanceof Error ? error.message : String(error) }
    }
    try {
      return await send(true)
    } catch (retryError) {
      return {
        outcome: 'failed',
        message: retryError instanceof Error ? retryError.message : String(retryError)
      }
    }
  }
}
