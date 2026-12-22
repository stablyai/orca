import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { paneAgentHostTerminal } from '@/lib/agent-session/resume/pane-agent-restart'

/** Stops the host's automatic resumes; with `history`, also fetches Orca's saved history of the chat. */
export function stopNativeChatHostRestarts(
  paneKey: string,
  history?: true
): Promise<string | null> {
  const host = paneAgentHostTerminal(paneKey)
  return callRuntimeRpc<{ history?: string | null }>(
    host ? { kind: 'environment', environmentId: host.environmentId } : { kind: 'local' },
    'terminal.chatAgentState',
    {
      ...(host ? { terminal: host.handle } : { paneKey }),
      cancelRestart: true,
      ...(history ? { history } : {})
    },
    { timeoutMs: 5_000 }
  ).then(
    (reply) => reply.history ?? null,
    // An older host has no automatic resume to stop and no saved history.
    () => null
  )
}
