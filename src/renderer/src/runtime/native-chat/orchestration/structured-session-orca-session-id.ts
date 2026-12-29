import { HOSTS_BEFORE, isMethodMissing } from '#shared/older-versions/hosts-before'
import {
  formatOrcaSessionAddress,
  isOrcaSessionId
} from '../../../../../shared/agent-session/identity/orca-session-address'
import { callRuntimeRpc } from '../../rpc/calls/runtime-rpc-call'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'

/**
 * A chat's Orca session ID: its `/clear` root's, which the host derives from the session records.
 * Null for an id that is not an Orca session id.
 */
export async function resolveStructuredSessionOrcaSessionId(
  target: RuntimeClientTarget,
  sessionId: string
): Promise<string | null> {
  if (!isOrcaSessionId(sessionId)) {
    return null
  }
  try {
    const result = await callRuntimeRpc(target, 'orchestration.sessionAddress', { sessionId })
    return result.orcaSessionId
  } catch (error) {
    // Why: a host that predates the method routes the current session's ID to the same chat.
    if (isMethodMissing(error, HOSTS_BEFORE.v1_4_220)) {
      return formatOrcaSessionAddress(sessionId)
    }
    throw error
  }
}
