// The native-chat host a bot's work runs on, installed on first use.
import type { StructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-host'
import { getStructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-registry'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import { isHostShuttingDown } from '../startup/quit/host-shutdown-state'

type HostRuntime = Pick<OrcaRuntimeService, 'ensureStructuredAgentSessionHost'>

/** Installs the native-chat host on first use. */
export async function requireStructuredHost(
  runtime: HostRuntime
): Promise<StructuredAgentSessionHost> {
  await runtime.ensureStructuredAgentSessionHost()
  const installed = getStructuredAgentSessionHost()
  if (!installed) {
    throw new Error('structured_sessions_unavailable')
  }
  return installed
}

/** As `requireStructuredHost`, for background work that must not outlive the app or server: once
 *  it is shutting down this never installs the host again, it cancels. */
export async function requireStructuredHostUnlessShuttingDown(
  runtime: HostRuntime
): Promise<StructuredAgentSessionHost> {
  if (isHostShuttingDown()) {
    throw Object.assign(new Error('structured_sessions_shutting_down'), { name: 'AbortError' })
  }
  return requireStructuredHost(runtime)
}

/** The host lookup a new conversation uses; `refuseDuringShutdown` is background work's. */
export function botStructuredHost(
  runtime: HostRuntime,
  refuseDuringShutdown?: true
): () => Promise<StructuredAgentSessionHost> {
  return refuseDuringShutdown
    ? () => requireStructuredHostUnlessShuttingDown(runtime)
    : () => requireStructuredHost(runtime)
}
