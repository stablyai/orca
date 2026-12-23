import {
  overlayEnvironmentVariables,
  readEnvironmentVariable
} from '../../shell/launch/environment-overlay'

export const CLAUDE_ENTRYPOINT_ENV = 'CLAUDE_CODE_ENTRYPOINT'
const ORCA_CLAUDE_CHAT_ENTRYPOINT = 'orca'
const CLAUDE_VSCODE_ENTRYPOINT = 'claude-vscode'

export function buildWindowsClaudeVSCodeHookGuardLines(): string[] {
  return [`if "%${CLAUDE_ENTRYPOINT_ENV}%"=="${CLAUDE_VSCODE_ENTRYPOINT}" exit /b 0`]
}

export function buildPosixClaudeVSCodeHookGuardLines(): string[] {
  return [`if [ "\${${CLAUDE_ENTRYPOINT_ENV}-}" = "${CLAUDE_VSCODE_ENTRYPOINT}" ]; then exit 0; fi`]
}

/** Only structured chats own this identity; other Claude processes retain their CLI default. */
export function withOrcaClaudeChatEntrypoint(
  env: Readonly<Record<string, string>>,
  platform: NodeJS.Platform
): Record<string, string> {
  return overlayEnvironmentVariables(
    env,
    { [CLAUDE_ENTRYPOINT_ENV]: ORCA_CLAUDE_CHAT_ENTRYPOINT },
    platform
  )
}

export function hasOrcaClaudeChatEntrypoint(
  env: Readonly<Record<string, string | undefined>>,
  platform: NodeJS.Platform = process.platform
): boolean {
  return (
    readEnvironmentVariable(env, CLAUDE_ENTRYPOINT_ENV, platform) === ORCA_CLAUDE_CHAT_ENTRYPOINT
  )
}
