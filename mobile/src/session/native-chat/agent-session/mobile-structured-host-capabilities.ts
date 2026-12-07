import {
  type AgentSessionTextAppendCapabilities,
  agentSessionTextAppendRequest
} from '../../../../../src/shared/agent-session/view/live-read/agent-session-text-append'
import {
  AGENT_SESSION_SUBSCRIBE_INSTALLS_HOST_CAPABILITY,
  AGENT_SESSION_TEXT_APPEND_RUNTIME_CAPABILITY,
  AGENT_SESSION_TOOL_OUTPUT_APPEND_RUNTIME_CAPABILITY
} from '../../../../../src/shared/agent-session/capabilities/agent-session-runtime-capabilities'
import {
  readRuntimeStatusProbe,
  recordRuntimeStatusProbe
} from '../../../transport/connection/runtime-status-probe'
import { decodeHostStatusReply, readHostStatusReply } from '../../../query/host-status-query'
import { hostStatusSchema } from '../../../transport/hosts/host-status-reply-schema'
import type { RpcClient } from '../../../transport/rpc/rpc-client-contract'

/** Synchronously check cached host capabilities; lets modern hosts skip the no-op hold RTT before subscribe. */
export function hostSubscribeInstallsHost(client: RpcClient): boolean {
  let status = readRuntimeStatusProbe(client)
  if (status === undefined) {
    const shell = hostStatusSchema.safeParse(client.getShellHostStatus?.())
    if (shell.success) {
      status = shell.data
    }
  }
  return status?.capabilities?.includes(AGENT_SESSION_SUBSCRIBE_INSTALLS_HOST_CAPABILITY) === true
}

// Read alongside the hold, so the stream's first open knows whether to ask for appends: this
// connection's probe, else the status the shell proved (direct hosts only), else the connection's status read.
export async function hostTextAppends(
  client: RpcClient
): Promise<AgentSessionTextAppendCapabilities | null> {
  let status = readRuntimeStatusProbe(client)
  const shell =
    status === undefined ? hostStatusSchema.safeParse(client.getShellHostStatus?.()) : null
  if (shell?.success) {
    status = shell.data
  } else if (status === undefined) {
    const reply = await readHostStatusReply(client, {
      timeoutMs: 15_000,
      failWhenDisconnected: true
    }).catch(() => null)
    const landed = reply ? decodeHostStatusReply(reply) : null
    if (landed) {
      recordRuntimeStatusProbe(client, landed.status)
    }
    status = landed?.status
  }
  const advertised = status?.capabilities ?? []
  return agentSessionTextAppendRequest({
    textAppend: advertised.includes(AGENT_SESSION_TEXT_APPEND_RUNTIME_CAPABILITY),
    toolOutputAppend: advertised.includes(AGENT_SESSION_TOOL_OUTPUT_APPEND_RUNTIME_CAPABILITY)
  })
}
