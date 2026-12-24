import {
  lstatSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmdirSync,
  statSync,
  symlinkSync,
  unlinkSync,
  type Dirent
} from 'node:fs'
import { readdir, realpath, stat, symlink } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { isDefinitiveAbsence } from '../../../../shared/errors/definitive-filesystem-absence'
import { errnoCodeOrUnknown } from '../../../../shared/errors/errno-code'
import { writeFileAtomically } from '../../../filesystem/atomic-file-publication'
import { lstatIfPresent, removeDirectoryLink } from '../../../filesystem/merged-directory-link'
import { linkNamesPath } from '../../../skills/provider-placement/skill-removable-placement'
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

type FileIdentity = { id: string; hardlinked: boolean }

async function fileIdentity(path: string): Promise<FileIdentity | undefined> {
  const entry = await stat(path, { bigint: true })
  if (!entry.isFile()) {
    return undefined
  }
  const id = entry.ino === 0n ? await realpath(path) : `${entry.dev}:${entry.ino}`
  return { id, hardlinked: entry.nlink !== 1n }
}

async function fileIdentities(
  paths: string[],
  onError?: (error: unknown) => void
): Promise<Set<string>> {
  const ids = new Set<string>()
  for (const path of new Set(paths)) {
    try {
      const file = await fileIdentity(path)
      if (file) {
        ids.add(file.id)
      }
    } catch (error) {
      const code = errnoCodeOrUnknown(error)
      if (isDefinitiveAbsence(error) || code === 'ELOOP') {
        continue
      }
      if (!onError || (code !== 'EACCES' && code !== 'EPERM')) {
        throw error
      }
      onError(error)
    }
  }
  return ids
}

export type ProfileFilePaths = {
  privatePaths: string[]
  /** Backups and runtime files; one Orca may not open must not stop every other file. */
  unsharedPaths: string[]
  settingsPaths: string[]
}

// Linked settings and credentials can themselves point at ordinary-looking filenames.
export function privateProfileFiles(
  home: string,
  paths: ProfileFilePaths = { privatePaths: [], unsharedPaths: [], settingsPaths: [] }
) {
  let privateIds: Set<string> | undefined
  let unsharedIds: Set<string> | undefined
  let settingsIds: Set<string> | undefined
  let unidentified: { error: unknown } | undefined
  return async (source: string, kind: 'settings' | 'shared'): Promise<boolean> => {
    let file: FileIdentity | undefined
    try {
      file = await fileIdentity(source)
    } catch (error) {
      if (isDefinitiveAbsence(error)) {
        return false
      }
      throw error
    }
    if (!file) {
      return false
    }
    const { id, hardlinked } = file
    const name = basename(await realpath(source)).toLowerCase()
    privateIds ??= await fileIdentities([
      ...PRIVATE_FILES.map((entry) => join(home, entry)),
      ...paths.privatePaths
    ])
    unsharedIds ??= await fileIdentities(paths.unsharedPaths, (error) => {
      unidentified ??= { error }
    })
    if (PRIVATE_FILES.includes(name) || privateIds.has(id) || unsharedIds.has(id)) {
      return true
    }
    if (kind === 'shared') {
      settingsIds ??= await fileIdentities([
        ...SETTINGS_FILES.map((entry) => join(home, entry)),
        ...paths.settingsPaths
      ])
      if (SETTINGS_FILES.includes(name) || settingsIds.has(id)) {
        return true
      }
    }
    // Only a hardlink can be another name for a file Orca could not identify.
    if (unidentified && hardlinked) {
      throw unidentified.error
    }
    return false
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

/** False for a link to a directory. */
export async function isFilledDirectory(path: string): Promise<boolean> {
  return Boolean((await lstatIfPresent(path))?.isDirectory()) && (await readdir(path)).length > 0
}

/** Names Orca never links; `synced` holds each claude.ai account's own skills. */
function isReservedSkillName(name: string): boolean {
  return name === 'synced' || name.startsWith('.')
}

/** Claude keeps its own entries in the account's skills folder, so link personal skills one by one. */
export async function linkClaudeProfileSkills(args: {
  source: string
  target: string
  platform: NodeJS.Platform
  onWarning: (error: unknown) => void
}): Promise<ClaudeProfileSurfaceOutcome> {
  const { source, target, platform, onWarning } = args
  let outcome: ClaudeProfileSurfaceOutcome = 'unchanged'
  let personal = new Set<string>()
  try {
    personal = new Set(await readdir(source))
  } catch (error) {
    if (!isDefinitiveAbsence(error)) {
      throw error
    }
  }
  const existing = new Set<string>()
  const settleEntry = async (entry: Dirent): Promise<void> => {
    try {
      if (
        entry.isSymbolicLink() &&
        !isReservedSkillName(entry.name) &&
        !personal.has(entry.name) &&
        (await linkNamesPath(join(target, entry.name), join(source, entry.name)))
      ) {
        await removeDirectoryLink(join(target, entry.name))
        outcome = 'synced'
        return
      }
    } catch (error) {
      onWarning(error)
    }
    existing.add(entry.name)
  }
  await Promise.all((await readdir(target, { withFileTypes: true })).map(settleEntry))
  for (const name of personal) {
    if (isReservedSkillName(name) || existing.has(name)) {
      continue
    }
    try {
      const skill = join(source, name)
      if ((await stat(skill)).isDirectory()) {
        await symlink(skill, join(target, name), platform === 'win32' ? 'junction' : 'dir')
        outcome = 'linked'
      }
    } catch (error) {
      // EEXIST: on a case-insensitive disk the account's `Foo` already takes the name `foo`.
      if (!isDefinitiveAbsence(error) && errnoCodeOrUnknown(error) !== 'EEXIST') {
        // One unreadable skill must not hide the rest.
        onWarning(error)
      }
    }
  }
  return outcome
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
