import {
  overlayEnvironmentVariables,
  readEnvironmentVariable
} from '../../../../shared/shell/launch/environment-overlay'

const CLAUDE_ARTIFACT_ENV = 'CLAUDE_CODE_ARTIFACT'

// Chats get Claude's Artifact tools unless told otherwise, so off is sent too. Only the user's
// per-agent environment outranks the setting: an inherited value can be a parent chat's own.
export function withClaudeArtifactChoice(
  env: Record<string, string>,
  configured: Readonly<Record<string, string>> | undefined,
  enabled: boolean,
  platform: NodeJS.Platform = process.platform
): Record<string, string> {
  return readEnvironmentVariable(configured ?? {}, CLAUDE_ARTIFACT_ENV, platform) !== undefined
    ? env
    : overlayEnvironmentVariables(env, { [CLAUDE_ARTIFACT_ENV]: enabled ? '1' : '0' }, platform)
}

/** What a chat needs from Claude Code whatever the user's settings. */
export function withClaudeChatEvents(env: Record<string, string>): Record<string, string> {
  return {
    ...env,
    // The turn translator relies on Claude's authoritative idle frame when no result arrives.
    CLAUDE_CODE_EMIT_SESSION_STATE_EVENTS: '1',
    CLAUDE_CODE_ENABLE_BG_SHELL_PRESSURE_REAP: env.CLAUDE_CODE_ENABLE_BG_SHELL_PRESSURE_REAP ?? '1'
  }
}
