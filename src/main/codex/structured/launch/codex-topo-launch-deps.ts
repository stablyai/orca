/** What Topo adds to a Codex chat's launch: its Harness flow, second brain and workspace MCP servers. */
export type CodexTopoLaunchDeps = {
  /** Extra developer instructions for this chat, e.g. the Harness flow it drives; null adds none. */
  resolveDeveloperInstructions?: (workspaceId: string, sessionId: string) => Promise<string | null>
  /** The owner's second brain for this chat's workspace; null adds none. */
  resolveBrainInstructions?: (workspaceId: string, sessionId: string) => Promise<string | null>
  /** Topo-managed MCP servers for the chat's workspace, as `-c` overrides plus the env they read. */
  resolveTopoMcp?: (
    workspaceId: string
  ) => Promise<{ configArgs: string[]; env: Record<string, string> } | null>
}
