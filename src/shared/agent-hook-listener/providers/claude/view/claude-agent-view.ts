import { z } from 'zod'
import { lazyZodSchema } from '../../../../schema/lazy-zod-schema'

export const CLAUDE_AGENT_VIEW_PATH = '/claude/agent-view'
export const CLAUDE_AGENT_VIEW_RELAY_METHOD = 'agent_hook.claudeAgentView'
export const CLAUDE_AGENT_VIEW_COMMAND = 'orca-agent-view'
export const CLAUDE_AGENT_VIEW_PLUGIN = 'orca-agent-view'
export const CLAUDE_AGENT_VIEW_SUBSCRIBE = 'terminal.subscribeClaudeAgentViews'

export const ClaudeAgentViewObservation = lazyZodSchema(() =>
  z.object({
    agentId: z.string().min(1).max(256).optional(),
    revision: z.number().int().nonnegative()
  })
)
export const ClaudeAgentViewSnapshot = lazyZodSchema(() =>
  z.array(
    z.object({
      paneKey: z.string(),
      sessionId: z.string(),
      agentId: z.string().optional()
    })
  )
)
export type ClaudeAgentViewSnapshot = z.infer<typeof ClaudeAgentViewSnapshot>

export function normalizeClaudeAgentViewChord(chord: string): string {
  return chord
    .toLowerCase()
    .replace(/control/g, 'ctrl')
    .replace(/option|opt/g, 'alt')
    .trim()
    .split(/\s+/)
    .map((stroke) => stroke.split('+').sort().join('+'))
    .join(' ')
}

export const CLAUDE_AGENT_VIEW_SHORTCUTS = [
  { chord: 'ctrl+alt+g', input: '\u001b[103;7u' },
  { chord: 'ctrl+alt+h', input: '\u001b[104;7u' },
  { chord: 'ctrl+alt+v', input: '\u001b[118;7u' }
] as const

/** `unsupported` because the session's config folder refuses Orca's plugin under managed settings. */
export const CLAUDE_AGENT_VIEW_PLUGIN_REFUSED = 'plugin-refused'
/** `unsupported` because the pane's launch left the plugin out, but this session's folder isn't known to refuse it. */
export const CLAUDE_AGENT_VIEW_PLUGIN_OMITTED = 'plugin-omitted'

/** Delimiter-separated normalized config folders known to refuse Orca's plugins on this host. */
export const CLAUDE_SIDELOAD_REFUSED_CONFIG_DIRS_ENV = 'ORCA_CLAUDE_SIDELOAD_REFUSED_CONFIG_DIRS'
/** Eligible agent-view plugin path preserved for allowed accounts when suppressed at pane spawn. */
export const CLAUDE_DEFERRED_AGENT_VIEW_PLUGIN_DIR_ENV =
  'ORCA_CLAUDE_DEFERRED_AGENT_VIEW_PLUGIN_DIR'
/** Fallback config dir preserved alongside the deferred agent-view plugin for allowed accounts. */
export const CLAUDE_DEFERRED_CONFIG_DIR_ENV = 'ORCA_CLAUDE_DEFERRED_CONFIG_DIR'
/** Eligible status-hook plugin path preserved for allowed accounts when suppressed at pane spawn. */
export const CLAUDE_DEFERRED_HOOK_PLUGIN_DIR_ENV = 'ORCA_CLAUDE_DEFERRED_HOOK_PLUGIN_DIR'

export type ClaudeAgentViewResult = {
  status: 'viewed' | 'unsupported' | 'busy' | 'permission' | 'unavailable' | 'denied' | 'timeout'
  reason?: string
}

export type ClaudeAgentViewSettings = { claudeSubagentNavigationEnabled?: boolean }
