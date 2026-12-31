export type AgentWorkspaceTrustSettings = {
  /** Off: never pre-trust. On: pre-trust unless the repo opted out. Defaults on. */
  agentWorkspaceTrustEnabled: boolean
  /** One-shot guard: repos saved before per-repo trust decisions were pinned to pre-trust. */
  agentWorkspaceTrustExistingReposMigrated?: boolean
}

/** Per-repo answer to "should Orca pre-trust this repo for agents?"; worktrees share their repo's answer. */
export const AGENT_WORKSPACE_TRUST_DECISIONS = ['pre-trust', 'agent-asks'] as const
export type AgentWorkspaceTrustDecision = (typeof AGENT_WORKSPACE_TRUST_DECISIONS)[number]

export function sanitizeAgentWorkspaceTrustDecision(
  value: unknown
): AgentWorkspaceTrustDecision | undefined {
  return AGENT_WORKSPACE_TRUST_DECISIONS.find((decision) => decision === value)
}

/** Global off always wins; a repo is pre-trusted unless it opted out. */
export function shouldPreTrustAgentWorkspace(
  globalEnabled: boolean | undefined,
  repoDecision: AgentWorkspaceTrustDecision | undefined
): boolean {
  return globalEnabled !== false && repoDecision !== 'agent-asks'
}

export function resolveAgentWorkspaceTrustOwner(args: {
  worktreeId?: string
  trustWorktreeId?: string
}): string | undefined {
  return args.trustWorktreeId ?? args.worktreeId
}
