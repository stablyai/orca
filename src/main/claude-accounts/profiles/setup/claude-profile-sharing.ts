import {
  lstatSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmdirSync,
  statSync,
  symlinkSync,
  unlinkSync,
  type Dirent,
  type Stats
} from 'node:fs'
import { readdir, readFile, realpath, stat, symlink } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { isDefinitiveAbsence } from '#shared/errors/definitive-filesystem-absence'
import { errnoCodeOrUnknown } from '#shared/errors/errno-code'
import { digestFileContent } from '../../../filesystem/file-content-observation'
import { writeFileAtomically } from '../../../filesystem/atomic-file-publication'
import { lstatIfPresent, removeDirectoryLink } from '../../../filesystem/merged-directory-link'
import { writePluginFileAtomically } from '../../../plugins/installation/plugin-atomic-file-write'
import { linkNamesPath } from '../../../skills/provider-placement/skill-removable-placement'
import type { ClaudeProfileSurfaceOutcome } from '../claude-profile-report'
import { ensureDirectory } from '../../../filesystem/ensure-directory'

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

export async function linkClaudeProfileDirectory(
  source: string,
  target: string,
  platform: NodeJS.Platform
): Promise<ClaudeProfileSurfaceOutcome> {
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
  let removeDir = false
  if (entry?.isSymbolicLink()) {
    try {
      return realpathSync(target) === canonical ? 'unchanged' : 'user-owned'
    } catch (error) {
      if (!isDefinitiveAbsence(error)) {
        throw error
      }
      try {
        unlinkSync(target)
      } catch (unlinkError) {
        if (platform !== 'win32') {
          throw unlinkError
        }
        // Dangling Windows junctions are removed as directories.
        removeDir = true
      }
    }
  } else if (entry) {
    if (!entry.isDirectory() || readdirSync(target).length > 0) {
      return 'user-owned'
    }
    removeDir = true
  }
  if (removeDir) {
    rmdirSync(target)
  }
  await ensureDirectory(dirname(target))
  // Link the source path so later user symlink changes are followed.
  symlinkSync(source, target, platform === 'win32' ? 'junction' : 'dir')
  return 'linked'
}

/** False for a link to a directory. */
export async function isFilledDirectory(path: string): Promise<boolean> {
  return Boolean((await lstatIfPresent(path))?.isDirectory()) && (await readdir(path)).length > 0
}

/** Names Orca never links; `synced` holds each claude.ai account's own skills. */
export function isReservedSkillName(name: string): boolean {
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
    personal = new Set((await readdir(source)).sort())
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

export type ClaudeProfileCopyRecord = {
  /** Holds a digest of the last copy. */
  path: string
  /** How to take a differing file that has no record, as in profiles older than the record. */
  missing: 'edited' | 'copy' | 'compare-times'
  /** Leaves out what Orca itself adds to the file in `home`. */
  userText?: (contents: Buffer, home: string) => string
}

async function readCopyRecord(path: string): Promise<string | undefined> {
  try {
    return await readFile(path, 'utf8')
  } catch (error) {
    if (isDefinitiveAbsence(error)) {
      return undefined
    }
    throw error
  }
}

/** Copy files because rename-replace saves break links; `record` keeps edits made to the copy. */
export async function copyClaudeProfileFile(
  source: string,
  target: string,
  render: (sourceText: Buffer) => Buffer = (sourceText) => sourceText,
  record?: ClaudeProfileCopyRecord,
  onManagedBytes?: (bytes: Buffer) => void
): Promise<ClaudeProfileSurfaceOutcome> {
  const last = record && (await readCopyRecord(record.path))
  let desired: Buffer
  let personal: Stats
  try {
    desired = render(readFileSync(source))
    personal = statSync(source)
  } catch (error) {
    if (isDefinitiveAbsence(error)) {
      return 'absent'
    }
    throw error
  }
  const digest = (contents: Buffer, file: string): string =>
    digestFileContent(record?.userText?.(contents, dirname(file)) ?? contents)
  const desiredDigest = digest(desired, source)
  let unchanged = false
  try {
    const entry = lstatSync(target)
    if (entry.isSymbolicLink()) {
      return 'user-owned'
    }
    const current = readFileSync(target)
    unchanged = current.equals(desired)
    const currentDigest = digest(current, target)
    if (record && currentDigest !== desiredDigest) {
      // An untouched copy is never newer than the personal change it lacks.
      const edited =
        last === undefined
          ? record.missing === 'edited' ||
            (record.missing === 'compare-times' && entry.mtimeMs > personal.mtimeMs)
          : last !== currentDigest
      if (edited) {
        return 'user-owned'
      }
    }
  } catch (error) {
    if (!isDefinitiveAbsence(error)) {
      throw error
    }
  }
  if (!unchanged) {
    writeFileAtomically(target, desired, { mode: personal.mode & 0o777 })
  }
  onManagedBytes?.(desired)
  // Recorded last: a crash in between can only make the copy count as edited.
  if (record && last !== desiredDigest) {
    await writePluginFileAtomically(record.path, desiredDigest, { mode: 0o600 })
  }
  return unchanged ? 'unchanged' : 'synced'
}
