import { overlayEnvironmentVariables } from '../../shell/launch/environment-overlay'

export const CLAUDE_ENTRYPOINT_ENV = 'CLAUDE_CODE_ENTRYPOINT'
const ORCA_CLAUDE_CHAT_ENTRYPOINT = 'orca'
// Claude Code refuses Code Mode under Orca's own entrypoint.
const ORCA_CLAUDE_CODE_MODE_ENTRYPOINT = 'sdk-ts'
const CLAUDE_VSCODE_ENTRYPOINT = 'claude-vscode'

export function isOrcaClaudeChat(env: NodeJS.ProcessEnv): boolean {
  const entrypoint = env[CLAUDE_ENTRYPOINT_ENV]
  return (
    entrypoint === ORCA_CLAUDE_CHAT_ENTRYPOINT || entrypoint === ORCA_CLAUDE_CODE_MODE_ENTRYPOINT
  )
}

export function buildWindowsClaudeVSCodeHookGuardLines(): string[] {
  return [`if "%${CLAUDE_ENTRYPOINT_ENV}%"=="${CLAUDE_VSCODE_ENTRYPOINT}" exit /b 0`]
}

export function buildPosixClaudeVSCodeHookGuardLines(): string[] {
  return [`if [ "\${${CLAUDE_ENTRYPOINT_ENV}-}" = "${CLAUDE_VSCODE_ENTRYPOINT}" ]; then exit 0; fi`]
}

/** Only structured chats own this identity; other Claude processes retain their CLI default. */
export function withOrcaClaudeChatEntrypoint(
  env: Readonly<Record<string, string>>,
  platform: NodeJS.Platform,
  codeMode = false
): Record<string, string> {
  return overlayEnvironmentVariables(
    env,
    {
      [CLAUDE_ENTRYPOINT_ENV]: codeMode
        ? ORCA_CLAUDE_CODE_MODE_ENTRYPOINT
        : ORCA_CLAUDE_CHAT_ENTRYPOINT
    },
    platform
  )
}
