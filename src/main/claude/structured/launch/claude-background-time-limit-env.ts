import {
  overlayEnvironmentVariables,
  readEnvironmentVariable
} from '../../../../shared/shell/launch/environment-overlay'

// Claude Code clamps background time limits to this (about 24.8 days).
const CLAUDE_BACKGROUND_TIME_LIMIT_CEILING_MS = '2147483647'
// BASH_MAX_TIMEOUT_MS raises the 2-hour cap; the background default replaces the 30-minute one.
const CLAUDE_BACKGROUND_TIME_LIMIT_ENV = [
  'BASH_MAX_TIMEOUT_MS',
  'BASH_DEFAULT_BACKGROUND_TIMEOUT_MS'
]

// Claude Code stops a chat's background commands after 30 minutes because SDK sessions count as
// unattended. A value the user set in the agent's own environment still wins.
export function withClaudeBackgroundTimeLimitChoice(
  env: Record<string, string>,
  configured: Readonly<Record<string, string>> | undefined,
  lifted: boolean,
  platform: NodeJS.Platform = process.platform
): Record<string, string> {
  if (!lifted) {
    return env
  }
  const patch: Record<string, string> = {}
  for (const name of CLAUDE_BACKGROUND_TIME_LIMIT_ENV) {
    if (readEnvironmentVariable(configured ?? {}, name, platform) === undefined) {
      patch[name] = CLAUDE_BACKGROUND_TIME_LIMIT_CEILING_MS
    }
  }
  return overlayEnvironmentVariables(env, patch, platform)
}
