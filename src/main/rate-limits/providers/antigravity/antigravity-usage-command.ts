import { TUI_AGENT_CONFIG } from '../../../../shared/agent-launch/catalog/tui-agent-config'

// Use `agy acp` and the `_antigravity/quota` extension method so Orca reads quota over ACP only.
export const ANTIGRAVITY_ACP_ARGS: readonly string[] = ['acp']

export const ANTIGRAVITY_ACP_QUOTA_METHOD = '_antigravity/quota'

// Allow cold binary startup plus one ACP initialize + quota exchange without blocking sibling providers.
export const ANTIGRAVITY_USAGE_TIMEOUT_MS = 30_000

// Disable background updater to avoid Windows console/focus theft (#27390) and CLI updates during quota probes; agy 1.4.2 requires true, not 1.
export const ANTIGRAVITY_PROBE_ENV = { AGY_CLI_DISABLE_AUTO_UPDATE: 'true' } as const

// Use same Antigravity binary name as command detection.
export function antigravityCommandName(): string {
  return TUI_AGENT_CONFIG.antigravity.detectCmd
}
