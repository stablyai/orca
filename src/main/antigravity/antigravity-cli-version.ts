import {
  hasReachedAppVersion,
  isValidAppVersion,
  parseCliVersion
} from '#shared/app-lifecycle/identity/app-version'

// Older Mac builds can still read the Keychain even when agy is asked to use files.
export function savedAgyMinimum(platform: NodeJS.Platform = process.platform) {
  return platform === 'darwin' ? '1.6.5' : '1.5.16'
}

export function requireSavedAgyVersion(version?: string | null, platform = process.platform) {
  const minimum = savedAgyMinimum(platform)
  if (!version || !isValidAppVersion(version)) {
    throw new Error('Orca could not check the agy version for this saved account.')
  }
  if (!hasReachedAppVersion(version, minimum)) {
    throw new Error(`Update agy to ${minimum} or newer to use saved accounts.`)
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
