import { parseCliVersion } from '#shared/app-lifecycle/identity/app-version'

export function parseAntigravityCliVersion(output: string | null | undefined): string | null {
  // A distribution wrapper can print its own version before agy's release line.
  const release = output?.match(/^[ \t]*agy[ \t]+(v?\d+\.\d+\.\d+\S*)/im)?.[1]
  return parseCliVersion(release) ?? parseCliVersion(output)
}
