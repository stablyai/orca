import {
  lstatSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmdirSync,
  statSync,
  symlinkSync,
  unlinkSync
} from 'node:fs'
import { realpath, stat } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { isDefinitiveAbsence } from '../../../../shared/errors/definitive-filesystem-absence'
import { writeFileAtomically } from '../../../filesystem/atomic-file-publication'
import type { ClaudeProfileSurfaceOutcome } from '../claude-profile-report'

export const PRIVATE_FILES = [
  '.config.json',
  '.credentials.json',
  '.claude.json',
  '.claude.json.backup',
  '.session_ingress_token',
  'hfi-auth.json'
]
export const SETTINGS_FILES = ['settings.json', 'settings.local.json']

async function fileIdentity(path: string): Promise<string | undefined> {
  const entry = await stat(path, { bigint: true })
  if (!entry.isFile()) {
    return undefined
  }
  return entry.ino === 0n ? realpath(path) : `${entry.dev}:${entry.ino}`
}

async function fileIdentities(paths: string[]): Promise<Set<string>> {
  const ids = new Set<string>()
  for (const path of new Set(paths)) {
    try {
      const id = await fileIdentity(path)
      if (id) {
        ids.add(id)
      }
    } catch (error) {
      const loop =
        typeof error === 'object' && error !== null && 'code' in error && error.code === 'ELOOP'
      if (!isDefinitiveAbsence(error) && !loop) {
        throw error
      }
    }
  }
  return ids
}

// Linked settings and credentials can themselves point at ordinary-looking filenames.
export function privateProfileFiles(
  home: string,
  extraPaths: string[] = [],
  settingsPaths: string[] = []
) {
  let privateIds: Set<string> | undefined
  let settingsIds: Set<string> | undefined
  return async (source: string, kind: 'settings' | 'shared'): Promise<boolean> => {
    let id: string | undefined
    try {
      id = await fileIdentity(source)
    } catch (error) {
      if (isDefinitiveAbsence(error)) {
        return false
      }
      throw error
    }
    if (!id) {
      return false
    }
    const name = basename(await realpath(source)).toLowerCase()
    privateIds ??= await fileIdentities([
      ...PRIVATE_FILES.map((file) => join(home, file)),
      ...extraPaths
    ])
    if (PRIVATE_FILES.includes(name) || privateIds.has(id)) {
      return true
    }
    if (kind === 'settings') {
      return false
    }
    settingsIds ??= await fileIdentities([
      ...SETTINGS_FILES.map((file) => join(home, file)),
      ...settingsPaths
    ])
    return SETTINGS_FILES.includes(name) || settingsIds.has(id)
  }
}

export function linkClaudeProfileDirectory(
  source: string,
  target: string,
  platform: NodeJS.Platform
): ClaudeProfileSurfaceOutcome {
  let canonical: string
  try {
    canonical = realpathSync(source)
  } catch (error) {
    if (isDefinitiveAbsence(error)) {
      return 'absent'
    }
    throw error
  }
  let entry: ReturnType<typeof lstatSync> | undefined
  try {
    entry = lstatSync(target)
  } catch (error) {
    if (!isDefinitiveAbsence(error)) {
      throw error
    }
  }
  if (entry?.isSymbolicLink()) {
    try {
      return realpathSync(target) === canonical ? 'unchanged' : 'user-owned'
    } catch (error) {
      if (!isDefinitiveAbsence(error)) {
        throw error
      }
      unlinkSync(target)
    }
  } else if (entry) {
    if (!entry.isDirectory() || readdirSync(target).length > 0) {
      return 'user-owned'
    }
    rmdirSync(target)
  }
  mkdirSync(dirname(target), { recursive: true })
  // Link the source path so later user symlink changes are followed.
  symlinkSync(source, target, platform === 'win32' ? 'junction' : 'dir')
  return 'linked'
}

/** Copy files because rename-replace saves break links. */
export function copyClaudeProfileFile(
  source: string,
  target: string,
  render: (sourceText: Buffer) => Buffer = (sourceText) => sourceText
): ClaudeProfileSurfaceOutcome {
  let desired: Buffer
  let mode: number
  try {
    desired = render(readFileSync(source))
    mode = statSync(source).mode & 0o777
  } catch (error) {
    if (isDefinitiveAbsence(error)) {
      return 'absent'
    }
    throw error
  }
  try {
    if (lstatSync(target).isSymbolicLink()) {
      return 'user-owned'
    }
    if (readFileSync(target).equals(desired)) {
      return 'unchanged'
    }
  } catch (error) {
    if (!isDefinitiveAbsence(error)) {
      throw error
    }
  }
  writeFileAtomically(target, desired, { mode })
  return 'synced'
}
