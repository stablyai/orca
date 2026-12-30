export const CLAUDE_ENTRYPOINT_ENV = 'CLAUDE_CODE_ENTRYPOINT'
const CLAUDE_VSCODE_ENTRYPOINT = 'claude-vscode'

export function buildWindowsClaudeVSCodeHookGuardLines(): string[] {
  return [`if "%${CLAUDE_ENTRYPOINT_ENV}%"=="${CLAUDE_VSCODE_ENTRYPOINT}" exit /b 0`]
}

export function buildPosixClaudeVSCodeHookGuardLines(): string[] {
  return [`if [ "\${${CLAUDE_ENTRYPOINT_ENV}-}" = "${CLAUDE_VSCODE_ENTRYPOINT}" ]; then exit 0; fi`]
}

/** On Windows, lift a differently cased explicit entrypoint so the SDK sees it instead of adding a duplicate default. */
export function normalizeClaudeEntrypointEnv(
  env: Readonly<Record<string, string>>,
  platform: NodeJS.Platform
): Record<string, string> {
  if (platform !== 'win32') {
    return { ...env }
  }
  let explicit: string | undefined
  const next: Record<string, string> = {}
  for (const [key, value] of Object.entries(env)) {
    if (key.toUpperCase() === CLAUDE_ENTRYPOINT_ENV) {
      explicit = value
    } else {
      next[key] = value
    }
  }
  if (explicit !== undefined) {
    next[CLAUDE_ENTRYPOINT_ENV] = explicit
  }
  return next
}
