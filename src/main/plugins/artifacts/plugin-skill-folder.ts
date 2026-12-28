import { lstat, readdir, realpath } from 'node:fs/promises'
import { basename, join, relative, resolve, sep } from 'node:path'
import type { PluginManifest } from '#shared/plugins/manifest/plugin-manifest'
import {
  PLUGIN_SKILL_TOTAL_LIMIT,
  type PluginSkillContribution
} from '#shared/plugins/contributions/plugin-skill-contribution'
import { declaredSkillMetadata } from '#shared/skills/discovery/skill-metadata'
import {
  SkillPackageManifestV1Schema,
  validateSkillPackageName,
  validateSkillPackagePath
} from '#shared/skills/packages/skill-package-manifest'
import {
  checkSkillPackageShape,
  isOsMetadataSkillEntryName,
  SKILL_PACKAGE_OBSERVATION_LIMITS as LIMITS
} from '../../skills/package-archive/skill-package-identity'
import {
  readContainedPluginArtifactText,
  resolvePathFromRealRoot
} from './plugin-contained-artifact'
import type { PluginArtifactValidationResult } from './plugin-artifact-validation'
import { DEV_FOLDER_SKIPPED_DIRECTORIES } from './plugin-content-hash'
import { errorMessage } from '#shared/errors/error-message'

const SKILL_FILE = 'SKILL.md'
const SKILL_FILE_MAX_BYTES = 256 * 1024

// Why these codes: they say the folder could not be read now, not that its content changed.
const TRANSIENT_READ_CODES = new Set([
  'EACCES',
  'EPERM',
  'EBUSY',
  'EMFILE',
  'ENFILE',
  'EAGAIN',
  'EIO',
  'ETIMEDOUT'
])

/** True when the error, or a `cause` it wraps, has one of those codes. Why never the message:
 *  it can hold a path, and a rejected `skills/EIO` link is a content failure, not a read one. */
export function isTransientReadError(error: unknown): boolean {
  let current: unknown = error
  for (let depth = 0; depth < 4 && typeof current === 'object' && current !== null; depth += 1) {
    const code: unknown = 'code' in current ? current.code : undefined
    if (typeof code === 'string' && TRANSIENT_READ_CODES.has(code)) {
      return true
    }
    current = 'cause' in current ? current.cause : undefined
  }
  return false
}

/** One skill a plugin places: its name, and the folder Orca packages and installs. */
export type PluginSkill = {
  name: string
  description: string
  /** Plugin-relative, `/`-separated. */
  path: string
  directory: string
  providers?: PluginSkillContribution['providers']
}

async function hasSkillFile(directory: string): Promise<boolean> {
  try {
    const names = await readdir(directory)
    if (!names.includes(SKILL_FILE)) {
      // Why by name: APFS and NTFS open `skill.md` as `SKILL.md`, but packaging needs the exact name.
      const misspelled = names.find((name) => name.toLowerCase() === SKILL_FILE.toLowerCase())
      if (misspelled !== undefined) {
        throw new Error(`holds "${misspelled}"; the skill file must be spelled ${SKILL_FILE}`)
      }
      return false
    }
    return (await lstat(join(directory, SKILL_FILE))).isFile()
  } catch (error) {
    // Why only these: a folder that can't be read now must fail as a read error, which keeps
    // its placed skills, not read as a folder without a skill.
    const code = error instanceof Error && 'code' in error ? error.code : undefined
    if (code === 'ENOENT' || code === 'ENOTDIR') {
      return false
    }
    throw error
  }
}

const SHAPE_ERRORS: Record<string, string> = {
  'skill-package-link': 'holds a link; a skill holds only regular files and folders',
  'skill-package-special-file': 'holds something that is not a regular file or folder',
  'skill-case-collision': 'holds two paths that differ only in letter case',
  'skill-package-depth-limit': `nests folders more than ${LIMITS.maximumDepth} deep`,
  'skill-package-entry-limit': `holds more than ${LIMITS.maximumEntries} entries`,
  'skill-package-file-count-limit': `holds more than ${LIMITS.maximumFiles} files`,
  'skill-package-file-size-limit': `holds a file over ${LIMITS.maximumSingleFileBytes / 1024 / 1024} MiB`,
  'skill-package-total-size-limit': `is over ${LIMITS.maximumTotalBytes / 1024 / 1024} MiB in total`
}

/** Checks what Skill Sharing checks when it packages the folder, so a skill that can't be placed
 *  fails here, before approval. Why lstat-only: a link could hand agents a file outside the plugin. */
async function assertPackageableSkill(directory: string): Promise<void> {
  try {
    await checkSkillPackageShape(directory, LIMITS, async (path) => {
      // Why refuse: a dev folder's content hash skips these, so approval would not cover them.
      if (DEV_FOLDER_SKIPPED_DIRECTORIES.has(basename(path))) {
        throw new Error(`holds a ${basename(path)} folder, which a skill may not`)
      }
      return false
    })
  } catch (error) {
    const message = errorMessage(error)
    throw new Error(SHAPE_ERRORS[message] ?? message, { cause: error })
  }
  await assertPackagePaths(directory, directory)
}

/** Each file the package would hold must pass the package path rules: the shape check counts
 *  folder depth, not path segments, names or length. Runs after it, so the walk is bounded. */
async function assertPackagePaths(root: string, directory: string): Promise<void> {
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const full = join(directory, entry.name)
    if (entry.isDirectory()) {
      await assertPackagePaths(root, full)
      continue
    }
    // Why skip: packaging leaves OS metadata files out.
    if (isOsMetadataSkillEntryName(entry.name)) {
      continue
    }
    if (DEV_FOLDER_SKIPPED_DIRECTORIES.has(entry.name)) {
      throw new Error(`holds a ${entry.name} file, which a skill may not`)
    }
    const packagePath = relative(root, full).split(sep).join('/')
    try {
      validateSkillPackagePath(packagePath)
    } catch {
      throw new Error(
        `holds "${packagePath}", which a skill can't hold: at most 16 path parts, none ending in a dot or space, without : * ? " < > |`
      )
    }
  }
}

async function readSkill(
  rootDir: string,
  folder: string,
  path: string,
  providers: PluginSkillContribution['providers']
): Promise<PluginSkill> {
  // Why: a dev folder's content hash skips these folders, so approval would not cover the skill.
  const skipped = path.split('/').find((segment) => DEV_FOLDER_SKIPPED_DIRECTORIES.has(segment))
  if (skipped !== undefined) {
    throw new Error(`is inside a ${skipped} folder, which a skill may not be`)
  }
  await assertPackageableSkill(folder)
  const text = await readContainedPluginArtifactText(
    rootDir,
    `${path}/${SKILL_FILE}`,
    SKILL_FILE_MAX_BYTES
  )
  const metadata = declaredSkillMetadata(text)
  if (!metadata) {
    throw new Error(`${SKILL_FILE} needs name and description frontmatter`)
  }
  const folderName = path.split('/').at(-1)
  // Why the folder name: sibling skills link each other as `../<name>/SKILL.md`.
  if (metadata.name !== folderName) {
    throw new Error(`${SKILL_FILE} name "${metadata.name}" must match its folder "${folderName}"`)
  }
  try {
    validateSkillPackageName(metadata.name)
  } catch {
    throw new Error(`"${metadata.name}" is not a skill name: lowercase letters, digits and -`)
  }
  // Why the package schema: a description it refuses passes approval but can't be placed.
  const description = SkillPackageManifestV1Schema.shape.description
  if (!description.safeParse(metadata.description).success) {
    throw new Error(`${SKILL_FILE} description is over ${description.maxLength} characters`)
  }
  return {
    name: metadata.name,
    description: metadata.description,
    path,
    directory: folder,
    providers
  }
}

async function entrySkills(
  rootDir: string,
  rootReal: string,
  contribution: PluginSkillContribution
): Promise<PluginSkill[]> {
  const path = contribution.path.replaceAll('\\', '/')
  const folder = await resolvePathFromRealRoot(rootDir, rootReal, path, 'directory')
  if (await hasSkillFile(folder)) {
    return [await readSkill(rootDir, folder, path, contribution.providers)]
  }
  const children = (await readdir(folder, { withFileTypes: true }))
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort()
  const skills: PluginSkill[] = []
  for (const child of children) {
    if (await hasSkillFile(join(folder, child))) {
      skills.push(
        await readSkill(rootDir, join(folder, child), `${path}/${child}`, contribution.providers)
      )
    }
  }
  if (skills.length === 0) {
    throw new Error(`holds no ${SKILL_FILE}, directly or in a subfolder`)
  }
  return skills
}

/** Every skill the entries declare: an entry is one skill folder, or a folder of them. */
export async function resolvePluginSkills(
  rootDir: string,
  contributions: readonly PluginSkillContribution[]
): Promise<PluginSkill[]> {
  const rootReal = await realpath(resolve(rootDir))
  const skills: PluginSkill[] = []
  for (const contribution of contributions) {
    try {
      skills.push(...(await entrySkills(rootDir, rootReal, contribution)))
    } catch (error) {
      throw new Error(`skill ${contribution.path}: ${errorMessage(error)}`, { cause: error })
    }
  }
  const names = new Set<string>()
  for (const skill of skills) {
    if (names.has(skill.name)) {
      throw new Error(`skill ${skill.path}: another entry also adds "${skill.name}"`)
    }
    names.add(skill.name)
  }
  if (skills.length > PLUGIN_SKILL_TOTAL_LIMIT) {
    throw new Error(`adds more than ${PLUGIN_SKILL_TOTAL_LIMIT} skills`)
  }
  return skills
}

export async function validatePluginSkillArtifacts(
  rootDir: string,
  manifest: PluginManifest
): Promise<PluginArtifactValidationResult> {
  if (manifest.contributes.skills.length === 0) {
    return { ok: true }
  }
  try {
    await resolvePluginSkills(rootDir, manifest.contributes.skills)
    return { ok: true }
  } catch (error) {
    return { ok: false, error: errorMessage(error) }
  }
}
