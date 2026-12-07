import {
  AGENT_SESSION_PROMPT_SUGGESTIONS_RUNTIME_CAPABILITY,
  AGENT_SESSION_TEXT_APPEND_RUNTIME_CAPABILITY,
  AGENT_SESSION_TOOL_OUTPUT_APPEND_RUNTIME_CAPABILITY
} from '../../../../../src/shared/agent-session/capabilities/agent-session-runtime-capabilities'
import {
  type AgentSessionTextAppendCapabilities,
  agentSessionTextAppendRequest
} from '../../../../../src/shared/agent-session/view/live-read/agent-session-text-append'
import type { AgentSessionPromptSuggestion } from '../../../../../src/shared/agent-session/agent-session-wire'
import { decodeHostStatusReply, readHostStatusReply } from '../../../query/host-status-query'
import {
  readRuntimeStatusProbe,
  recordRuntimeStatusProbe
} from '../../../transport/connection/runtime-status-probe'
import { hostStatusSchema } from '../../../transport/hosts/host-status-reply-schema'
import type { RpcClient } from '../../../transport/rpc/rpc-client-contract'

export type HostSubscribeCapabilities = {
  textAppend: AgentSessionTextAppendCapabilities | null
  promptSuggestions: boolean
}

// Read alongside the hold, so the stream's first open knows which capabilities to ask for: this
// connection's probe, else the status the shell proved (direct hosts only), else the connection's status read.
export async function hostSubscribeCapabilities(
  client: RpcClient
): Promise<HostSubscribeCapabilities> {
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
  return {
    textAppend: agentSessionTextAppendRequest({
      textAppend: advertised.includes(AGENT_SESSION_TEXT_APPEND_RUNTIME_CAPABILITY),
      toolOutputAppend: advertised.includes(AGENT_SESSION_TOOL_OUTPUT_APPEND_RUNTIME_CAPABILITY)
    }),
    promptSuggestions: advertised.includes(AGENT_SESSION_PROMPT_SUGGESTIONS_RUNTIME_CAPABILITY)
  }
}

/** Returns the session's next-message suggestion only while live, idle, and unqueued. */
export function liveStructuredPromptSuggestion(
  suggestion: AgentSessionPromptSuggestion | null | undefined,
  eligible: boolean
): string | null {
  const text = eligible ? suggestion?.text : undefined
  return text && text.trim() !== '' ? text : null
}
