import {
  hasReachedAppVersion,
  isValidAppVersion,
  parseCliVersion
} from '#shared/app-lifecycle/identity/app-version'

export const AGY_ISOLATION_MINIMUM_VERSION = '1.5.16'

export function parseAntigravityCliVersion(
  output: string | null | undefined,
  stderr?: string
): string | null {
  // Wrappers can print a banner or update notice before agy's own release line.
  let release: string | null = null
  for (const text of [output, stderr]) {
    for (const [, version] of text?.matchAll(/^[ \t]*agy[ \t]+v?(\d\S*)[ \t]*$/gim) ?? []) {
      if (!isValidAppVersion(version)) {
        continue
      }
      if (release && release !== version) {
        return null
      }
      release = version
    }
  }
  return release ?? parseCliVersion(output?.trim() ? output : stderr)
}

export async function checkAgyTerminalVersion(
  program: string,
  prefix: string[],
  args: string[],
  env: NodeJS.ProcessEnv,
  cwd?: string
) {
  for (const arg of args) {
    if (arg === '--') {
      break
    }
    if (/^--?(?:gemini[-_]dir|app[-_]data[-_]dir)(?:=|$)/.test(arg)) {
      throw new Error('Cannot override directories for a saved Antigravity account.')
    }
  }
  const { runProcess } = await import('@orca/process-host')
  const result = await runProcess({
    program,
    args: [...prefix, '--version'],
    env,
    cwd,
    timeoutMs: 5000,
    maxOutputBytes: 4096
  })
  const version = result.code === 0 && parseAntigravityCliVersion(result.stdout, result.stderr)
  if (!version || !hasReachedAppVersion(version, AGY_ISOLATION_MINIMUM_VERSION)) {
    throw new Error(
      `Update agy to ${AGY_ISOLATION_MINIMUM_VERSION} or newer to use saved accounts.`
    )
  }
}
