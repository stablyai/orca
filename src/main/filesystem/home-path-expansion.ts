import { join, sep } from 'node:path'
import { resolveAbsoluteDirOverride } from '../../shared/file-access/absolute-dir-override'

export function expandLeadingHomePath(input: string, home: string): string {
  if (input === '~') {
    return home
  }
  if (input.startsWith(`~${sep}`) || (process.platform === 'win32' && input.startsWith('~/'))) {
    return join(home, input.slice(2))
  }
  return input
}

/** Trimmed, tilde-expanded directory override, or undefined when empty or relative (#13082). */
export function resolveHomeDirOverride(
  value: string | undefined,
  home: string
): string | undefined {
  return (
    resolveAbsoluteDirOverride(expandLeadingHomePath(value?.trim() ?? '', home), '') || undefined
  )
}
