import {
  overlayEnvironmentVariables,
  readEnvironmentVariable
} from '../../../../shared/shell/launch/environment-overlay'
import { claudeBackgroundTimeLimitMs } from '../../../../shared/native-chat/settings/native-chat-claude-background-time-limit'

// Claude Code's own cap on background time limits unless BASH_MAX_TIMEOUT_MS raises it.
const CLAUDE_BACKGROUND_TIME_LIMIT_DEFAULT_MAX_MS = 7_200_000

// Claude Code stops a chat's background commands after 30 minutes because SDK sessions count as
// unattended. A value the user set in the agent's own environment still wins.
export function withClaudeBackgroundTimeLimitChoice(
  env: Record<string, string>,
  configured: Readonly<Record<string, string>> | undefined,
  minutes: number,
  platform: NodeJS.Platform = process.platform
): Record<string, string> {
  const limitMs = claudeBackgroundTimeLimitMs(minutes)
  if (limitMs === null) {
    return env
  }
  const wanted: Record<string, string> = {
    BASH_DEFAULT_BACKGROUND_TIMEOUT_MS: String(limitMs)
  }
  if (limitMs > CLAUDE_BACKGROUND_TIME_LIMIT_DEFAULT_MAX_MS) {
    wanted.BASH_MAX_TIMEOUT_MS = String(limitMs)
  }
  const patch: Record<string, string> = {}
  for (const [name, value] of Object.entries(wanted)) {
    if (readEnvironmentVariable(configured ?? {}, name, platform) === undefined) {
      patch[name] = value
    }
  }
  return overlayEnvironmentVariables(env, patch, platform)
}
