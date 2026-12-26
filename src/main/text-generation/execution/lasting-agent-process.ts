/** Antigravity can open a browser sign-in; OpenCode 2 model listing starts its shared service. */
export function mayStartLastingProcess(agentId: string, run: 'prompt' | 'model-list'): boolean {
  return (
    agentId === 'antigravity' ||
    (run === 'model-list' && (agentId === 'opencode' || agentId === 'opencode2'))
  )
}
