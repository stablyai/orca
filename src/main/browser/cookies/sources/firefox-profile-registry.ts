import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { basename, isAbsolute, join, resolve } from 'node:path'

export type FirefoxRegisteredProfile = {
  name: string
  /** Absolute profile folder. Stays in main; the renderer only sees the opaque id. */
  folder: string
}

/** Profiles that `profiles.ini` in `iniDir` registers, relative ones resolved against `iniDir`. */
export function readFirefoxRegisteredProfiles(iniDir: string): FirefoxRegisteredProfile[] {
  let text: string
  try {
    text = readFileSync(join(iniDir, 'profiles.ini'), 'utf8')
  } catch {
    return []
  }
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

/** Same folder by the host's file name rules; Windows and macOS profile folders ignore case. */
export function firefoxProfileFolderKey(folder: string): string {
  const resolved = resolve(folder)
  return process.platform === 'win32' || process.platform === 'darwin'
    ? resolved.toLowerCase()
    : resolved
}

/** A stable id that names a registered folder without exposing or accepting its path. */
export function firefoxCustomProfileId(folder: string): string {
  const digest = createHash('sha256').update(firefoxProfileFolderKey(folder)).digest('hex')
  return `custom-${digest.slice(0, 16)}`
}
