import { createHash } from 'node:crypto'
import { basename, isAbsolute, join, resolve } from 'node:path'

export type FirefoxRegisteredProfile = {
  name: string
  /** Absolute profile folder. Stays in main; the renderer only sees the opaque id. */
  folder: string
}

/** Profiles that the `profiles.ini` text from `iniDir` registers, relative ones resolved against `iniDir`. */
export function parseFirefoxProfilesIni(text: string, iniDir: string): FirefoxRegisteredProfile[] {
  const profiles: FirefoxRegisteredProfile[] = []
  let section: Map<string, string> | null = null
  const flush = (): void => {
    const path = section?.get('Path')
    if (!section || !path) {
      return
    }
    // Firefox writes IsRelative=0 only for folders picked outside its own directory.
    const folder = section.get('IsRelative') === '0' ? path : join(iniDir, path)
    if (isAbsolute(folder)) {
      profiles.push({ name: section.get('Name') || basename(folder), folder: resolve(folder) })
    }
  }
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim()
    if (line.startsWith('[')) {
      flush()
      section = /^\[Profile\d+\]$/i.test(line) ? new Map() : null
      continue
    }
    const separator = line.indexOf('=')
    if (section && separator > 0) {
      section.set(line.slice(0, separator).trim(), line.slice(separator + 1).trim())
    }
  }
  flush()
  return profiles
}

/** Same folder for de-duplication. Only Windows folds case: a macOS volume may be case-sensitive,
 *  and listing one folder twice is harmless while hiding a distinct one is not. */
export function firefoxProfileFolderKey(folder: string): string {
  const resolved = resolve(folder)
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved
}

/** A stable id that names a registered folder without exposing or accepting its path. */
export function firefoxCustomProfileId(folder: string): string {
  const digest = createHash('sha256').update(firefoxProfileFolderKey(folder)).digest('hex')
  return `custom-${digest.slice(0, 16)}`
}
