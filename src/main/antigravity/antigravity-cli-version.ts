import { recordAgyAccountResult as countAgy } from '../telemetry/agy-account-result'
import { savedAgyMinimum as sharedMinimum } from '#shared/agent-accounts/antigravity/antigravity-cli-login'
import {
  hasReachedAppVersion,
  isValidAppVersion,
  parseCliVersion
} from '#shared/app-lifecycle/identity/app-version'

export const savedAgyMinimum = (platform: NodeJS.Platform = process.platform) =>
  sharedMinimum(platform)

export function requireSavedAgyVersion(
  version?: string | null,
  platform = process.platform,
  tooOld = ({ minimumVersion }: { version: string; minimumVersion: string }) =>
    new Error(`Update agy to ${minimumVersion} or newer to use saved accounts.`)
) {
  const minimum = savedAgyMinimum(platform)
  if (!version || !isValidAppVersion(version)) {
    countAgy('unreadable_version')
    throw new Error('Orca could not check the agy version for this saved account.')
  }
  if (!hasReachedAppVersion(version, minimum)) {
    countAgy('old_cli')
    throw tooOld({ version, minimumVersion: minimum })
  }
}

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

export function agyMaintenanceCommand(args: string[]) {
  return ['update', 'help', '--help', '-h', '--version'].includes(args[0])
}

export async function checkAgyTerminalVersion(
  program: string,
  prefix: readonly string[],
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
  }).catch(() => null)
  const version =
    result?.code === 0 && !result.timedOut
      ? parseAntigravityCliVersion(result.stdout, result.stderr)
      : null
  if (!version && prefix.length && !result?.timedOut) {
    return false
  }
  requireSavedAgyVersion(version)
  return version
}
