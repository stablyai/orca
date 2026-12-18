import {
  claudeHarnessLaunchOptions,
  type ClaudeInstructionResolvers
} from './claude-harness-launch-options'
import type { ResolveTopoMcp } from './claude-topo-mcp-plugin'

export { withHarnessSystemPrompt } from './claude-harness-launch-options'
export { withTopoMcpPlugin } from './claude-topo-mcp-plugin'

/** What Topo adds to a Claude chat's launch: its workspace MCP servers, Harness flow and second brain. */
export type ClaudeTopoLaunchDeps = ClaudeInstructionResolvers & {
  /** Topo-managed MCP servers for the chat's workspace. */
  resolveTopoMcp?: ResolveTopoMcp
}

export async function claudeTopoLaunchExtras(
  deps: ClaudeTopoLaunchDeps,
  record: { sessionId: string; location: { workspaceId: string } }
) {
  return {
    topoMcp: (await deps.resolveTopoMcp?.(record.location.workspaceId)) ?? null,
    harness: await claudeHarnessLaunchOptions(deps, record)
  }
}
