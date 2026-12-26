import { join } from 'node:path'

export const ATOMCODE_DEFAULT_MODEL = 'AtomGit-lumen-alpha'

export function readAtomcodeConfiguredModel(
  env: Readonly<Record<string, string | undefined>>
): string {
  const v = env['ATOMCODE_MODEL']?.trim()
  return v || ATOMCODE_DEFAULT_MODEL
}

export function resolveAtomcodeHomeForEnv(
  env: Readonly<Record<string, string | undefined>>
): string {
  const home = env['USERPROFILE'] ?? env['HOME'] ?? '~'
  return env['ATOMCODE_HOME'] ?? join(home, '.atomcode')
}
