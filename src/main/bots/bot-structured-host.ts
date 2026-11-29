// The native-chat host a bot's sessions run on.
import type { StructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-host'
import { getStructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-registry'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'

/** Installs the native-chat host on first use. */
export async function requireStructuredHost(
  runtime: OrcaRuntimeService
): Promise<StructuredAgentSessionHost> {
  await runtime.ensureStructuredAgentSessionHost()
  const installed = getStructuredAgentSessionHost()
  if (!installed) {
    throw new Error('structured_sessions_unavailable')
  }
  return installed
}
