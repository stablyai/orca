import { join, win32 } from 'node:path'

/** Deduplicates Windows directory candidates case-insensitively by normalized path, preserving order. */
export function dedupeWindowsDirectories(directories: readonly string[]): string[] {
  const seen = new Set<string>()
  const result: string[] = []
  for (const dir of directories) {
    const key = win32.normalize(dir).toLowerCase()
    if (!seen.has(key)) {
      seen.add(key)
      result.push(dir)
    }
  }
  return result
}

/** A Windows env directory `<ENV>\<...segments>`, then `<defaultRoot>` when distinct and valid. */
export function windowsEnvSubdirectories(
  env: Readonly<Record<string, string>>,
  envKey: string,
  defaultRoot: string | null | undefined,
  ...segments: string[]
): string[] {
  const targetKey = envKey.toUpperCase()
  const configured = Object.entries(env)
    .find(([key]) => key.toUpperCase() === targetKey)?.[1]
    ?.trim()
  const fallbackRoot = defaultRoot?.trim()
  return dedupeWindowsDirectories([
    ...(configured && win32.isAbsolute(configured) ? [win32.join(configured, ...segments)] : []),
    ...(fallbackRoot && win32.isAbsolute(fallbackRoot)
      ? [win32.join(fallbackRoot, ...segments)]
      : [])
  ])
}

/** A Windows installer's `<LOCALAPPDATA>\<folder>\bin`, then the profile default it falls back to. */
export function windowsLocalAppDataBinDirectories(
  env: Readonly<Record<string, string>>,
  homePath: string,
  folder: string
): string[] {
  const localAppData = Object.entries(env)
    .find(([key]) => key.toUpperCase() === 'LOCALAPPDATA')?.[1]
    ?.trim()
  return [
    ...new Set([
      ...(localAppData && win32.isAbsolute(localAppData)
        ? [join(localAppData, folder, 'bin')]
        : []),
      join(homePath, 'AppData', 'Local', folder, 'bin')
    ])
  ]
}
