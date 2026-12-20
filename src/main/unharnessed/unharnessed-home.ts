import path from 'node:path'

/** Unharnessed expands a leading ~/ itself, including ~\ on Windows. */
export function expandUnharnessedHome(
  value: string | undefined,
  home: string,
  paths: Pick<typeof path, 'join' | 'sep'> = path
): string | undefined {
  if (value === '~') {
    return home
  }
  return value && (value.startsWith('~/') || (paths.sep === '\\' && value.startsWith('~\\')))
    ? paths.join(home, value.slice(2))
    : value
}
