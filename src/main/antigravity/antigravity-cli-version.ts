import { isValidAppVersion, parseCliVersion } from '#shared/app-lifecycle/identity/app-version'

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
