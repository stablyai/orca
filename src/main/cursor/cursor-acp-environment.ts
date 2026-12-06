// Git Bash's markers make Cursor run its PowerShell hook prelude in bash, so every tool call fails (#50797).
const GIT_BASH_ENV_KEYS = ['MSYSTEM', 'EXEPATH', 'SHELL'] as const

/** Drops Git Bash's markers from a Windows Cursor launch; elsewhere SHELL is the user's own. */
export function scrubCursorAcpEnvironment(
  env: Record<string, string>,
  platform: NodeJS.Platform = process.platform
): string[] {
  if (platform !== 'win32') {
    return []
  }
  for (const key of GIT_BASH_ENV_KEYS) {
    delete env[key]
  }
  return [...GIT_BASH_ENV_KEYS]
}
