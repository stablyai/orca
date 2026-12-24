import type { TuiAgent } from '../catalog/tui-agent'

// Why: Enter on Codex's "Update available" screen picks "Update now", which installs and exits.
export const STARTUP_UPDATE_PROMPT_SUPPRESSION_ARGS: Partial<Record<TuiAgent, readonly string[]>> =
  {
    codex: ['-c', 'check_for_update_on_startup=false'],
    aider: ['--no-check-update', '--no-show-release-notes'],
    cursor: ['--disable-auto-update']
  }

const STARTUP_UPDATE_PROMPT_SUPPRESSION_ENV: Partial<
  Record<TuiAgent, Readonly<Record<string, string>>>
> = {
  claude: { DISABLE_AUTOUPDATER: '1' },
  'claude-agent-teams': { DISABLE_AUTOUPDATER: '1' },
  opencode: { OPENCODE_DISABLE_AUTOUPDATE: 'true' },
  opencode2: { OPENCODE_DISABLE_AUTOUPDATE: 'true' },
  antigravity: { AGY_CLI_DISABLE_AUTO_UPDATE: 'true' },
  grok: { GROK_DISABLE_AUTOUPDATER: '1' },
  pi: { PI_SKIP_VERSION_CHECK: '1' },
  kimi: { KIMI_CODE_NO_AUTO_UPDATE: '1', KIMI_CLI_NO_AUTO_UPDATE: '1' }
}

const CLAUDE_UPDATE_OPT_OUTS = new Set([
  'DISABLE_AUTOUPDATER',
  'DISABLE_UPDATES',
  'CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC'
])

function setsOwnClaudePluginUpdates([key, value]: [string, string]): boolean {
  const name = key.toUpperCase()
  return (
    name === 'FORCE_AUTOUPDATE_PLUGINS' ||
    (CLAUDE_UPDATE_OPT_OUTS.has(name) && value !== '' && !/^(0|false)$/i.test(value))
  )
}

/** The env that keeps an agent's update screen away, given what its launch already sets. */
export function startupUpdatePromptSuppressionEnv(
  agent: TuiAgent,
  launchEnv: Readonly<Record<string, string>> | null | undefined
): Readonly<Record<string, string>> | undefined {
  const env = STARTUP_UPDATE_PROMPT_SUPPRESSION_ENV[agent]
  // Why: DISABLE_AUTOUPDATER also stops Claude's plugin updates, which show no screen.
  return (agent === 'claude' || agent === 'claude-agent-teams') &&
    !Object.entries(launchEnv ?? {}).some(setsOwnClaudePluginUpdates)
    ? { ...env, FORCE_AUTOUPDATE_PLUGINS: '1' }
    : env
}

/** What keeps an agent's update screen from taking the first Enter Orca sends; aider's flags must trail its args. */
export function startupUpdatePromptSuppression(
  agent: TuiAgent,
  launchEnv: Readonly<Record<string, string>> | null | undefined
): {
  args: readonly string[]
  env?: Readonly<Record<string, string>>
} {
  return {
    args: agent === 'aider' ? [] : (STARTUP_UPDATE_PROMPT_SUPPRESSION_ARGS[agent] ?? []),
    env: startupUpdatePromptSuppressionEnv(agent, launchEnv)
  }
}

/** Merges startup update-prompt suppression defaults without overriding or reordering explicit command assignments (case-insensitive for Windows). */
export function withStartupUpdatePromptSuppressionEnv(
  agent: TuiAgent,
  explicitEnv: Readonly<Record<string, string>> | undefined
): Record<string, string> | undefined {
  const defaults = startupUpdatePromptSuppressionEnv(agent, explicitEnv)
  if (!defaults && !explicitEnv) {
    return undefined
  }
  const merged: Record<string, string> = {}
  const explicitUpper = new Set(Object.keys(explicitEnv ?? {}).map((key) => key.toUpperCase()))
  for (const [key, value] of Object.entries(defaults ?? {})) {
    if (!explicitUpper.has(key.toUpperCase())) {
      merged[key] = value
    }
  }
  return { ...merged, ...explicitEnv }
}
