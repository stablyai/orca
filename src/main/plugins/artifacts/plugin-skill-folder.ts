import { lstat, readdir, realpath } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import type { PluginManifest } from '../../../shared/plugins/manifest/plugin-manifest'
import {
  PLUGIN_SKILL_TOTAL_LIMIT,
  type PluginSkillContribution
} from '../../../shared/plugins/contributions/plugin-skill-contribution'
import { declaredSkillMetadata } from '../../../shared/skills/discovery/skill-metadata'
import { validateSkillPackageName } from '../../../shared/skills/packages/skill-package-manifest'
import {
  readContainedPluginArtifactText,
  resolvePathFromRealRoot
} from './plugin-contained-artifact'
import type { PluginArtifactValidationResult } from './plugin-artifact-validation'

const SKILL_FILE = 'SKILL.md'
const SKILL_FILE_MAX_BYTES = 256 * 1024
// Why 512: the most files a Skill Sharing package, which places these skills, may hold.
const SKILL_MAX_FILES = 512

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
  return (await lstat(join(directory, SKILL_FILE)).catch(() => null))?.isFile() === true
}

// Why lstat: a link could hand agents a file outside the plugin the user reviewed.
async function assertPlainTree(directory: string, relative: string, count: { files: number }) {
  for (const entry of await readdir(join(directory, relative), { withFileTypes: true })) {
    const path = relative ? `${relative}/${entry.name}` : entry.name
    const stat = await lstat(join(directory, path))
    if (stat.isDirectory()) {
      await assertPlainTree(directory, path, count)
    } else if (!stat.isFile()) {
      throw new Error(`${path} is not a regular file or folder`)
    } else if (++count.files > SKILL_MAX_FILES) {
      throw new Error(`holds more than ${SKILL_MAX_FILES} files`)
    }
  }
}

async function readSkill(
  rootDir: string,
  folder: string,
  path: string,
  providers: PluginSkillContribution['providers']
): Promise<PluginSkill> {
  await assertPlainTree(folder, '', { files: 0 })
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
      throw new Error(
        `skill ${contribution.path}: ${error instanceof Error ? error.message : String(error)}`
      )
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
    return { ok: false, error: error instanceof Error ? error.message : String(error) }
  }
}
