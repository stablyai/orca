import { overlayEnvironmentVariables } from '../../shell/launch/environment-overlay'

export const CLAUDE_ENTRYPOINT_ENV = 'CLAUDE_CODE_ENTRYPOINT'
const ORCA_CLAUDE_CHAT_ENTRYPOINT = 'orca'
const CLAUDE_VSCODE_ENTRYPOINT = 'claude-vscode'
const CLAUDE_PRINT_MODE_ENTRYPOINT = 'sdk-cli'

/** The default a `claude -p` run records when its caller claims no identity. */
export function isClaudePrintModeEntrypoint(entrypoint: string): boolean {
  return entrypoint === CLAUDE_PRINT_MODE_ENTRYPOINT
}

export function isOrcaClaudeChat(env: NodeJS.ProcessEnv): boolean {
  return env[CLAUDE_ENTRYPOINT_ENV] === ORCA_CLAUDE_CHAT_ENTRYPOINT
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
  platform: NodeJS.Platform
): Record<string, string> {
  return overlayEnvironmentVariables(
    env,
    { [CLAUDE_ENTRYPOINT_ENV]: ORCA_CLAUDE_CHAT_ENTRYPOINT },
    platform
  )
}
