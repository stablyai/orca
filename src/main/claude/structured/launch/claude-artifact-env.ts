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
