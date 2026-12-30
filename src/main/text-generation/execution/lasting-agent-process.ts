import { isCustomAgentId } from '#shared/source-control/ai/generation/commit-message-agent-spec'

/** Antigravity can open a browser sign-in; OpenCode 2 model listing and custom commands can start a shared service. */
export function mayStartLastingProcess(agentId: string, run: 'prompt' | 'model-list'): boolean {
  return (
    agentId === 'antigravity' ||
    isCustomAgentId(agentId) ||
    (run === 'model-list' && (agentId === 'opencode' || agentId === 'opencode2'))
  )
}
