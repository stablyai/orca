// The native-chat host a bot's work runs on, installed on first use.
import type { StructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-host'
import { getStructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import type { ChatHostRuntime } from '../../runtime/session-tabs/chat/structured-chat-host-contract'
import { isHostShuttingDown } from '../../host/host-shutdown-state'
import type { StructuredAgentSessionHostRequest } from '../../runtime/agent-session/installation/structured-agent-session-runtime'

/** Installs the native-chat host on first use. */
export async function requireStructuredHost(
  runtime: ChatHostRuntime,
  request?: StructuredAgentSessionHostRequest
): Promise<StructuredAgentSessionHost> {
  await runtime.parts.chatHost.ensureStructuredAgentSessionHost(request)
  const installed = getStructuredAgentSessionHost()
  if (!installed) {
    throw new Error('structured_sessions_unavailable')
  }
  return installed
}

/** As `requireStructuredHost`, for background work that must not outlive the app or server: once
 *  it is shutting down this never installs the host again, it cancels. */
export async function requireStructuredHostUnlessShuttingDown(
  runtime: ChatHostRuntime
): Promise<StructuredAgentSessionHost> {
  if (isHostShuttingDown()) {
    throw Object.assign(new Error('structured_sessions_shutting_down'), { name: 'AbortError' })
  }
  // The installer checks again after every await on the way, so a shutdown that begins meanwhile
  // still never installs it.
  return requireStructuredHost(runtime, { refuseDuringShutdown: true })
}

/** The host lookup a new conversation uses; `refuseDuringShutdown` is background work's. */
export function botStructuredHost(
  runtime: ChatHostRuntime,
  refuseDuringShutdown?: true
): () => Promise<StructuredAgentSessionHost> {
  return refuseDuringShutdown
    ? () => requireStructuredHostUnlessShuttingDown(runtime)
    : () => requireStructuredHost(runtime)
}
