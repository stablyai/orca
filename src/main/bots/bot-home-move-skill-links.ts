import { lstat, readdir, symlink, unlink } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { linksTo } from './bot-own-skills-dir-link'

type Repair = { link: string; target: string }

/** Staged and backup junctions survive a process exit between the two Windows renames. */
export async function recoverMovedSkillLinks(
  directory: string,
  skills: string,
  oldSkills: readonly string[],
  wholeName?: string
): Promise<Repair[]> {
  const repairs = new Map<string, Repair & { artifacts: string[] }>()
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const match = /^(.+)\.orca-home-move-[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.exec(
      entry.name
    )
    if (!match || !entry.isSymbolicLink() || (wholeName && match[1] !== wholeName)) {
      continue
    }
    const name = match[1]
    const target = wholeName ? skills : join(skills, name)
    const allowed = [target, ...oldSkills.map((old) => (wholeName ? old : join(old, name)))]
    const artifact = join(directory, entry.name)
    if (
      !(await Promise.all(allowed.map((path) => linksTo(artifact, path, process.platform)))).some(
        Boolean
      )
    ) {
      continue
    }
    const repair = repairs.get(name) ?? { link: join(directory, name), target, artifacts: [] }
    repair.artifacts.push(artifact)
    repairs.set(name, repair)
  }
  for (const repair of repairs.values()) {
    const existing = await lstat(repair.link).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== 'ENOENT') {
        throw error
      }
      return null
    })
    if (!existing) {
      await symlink(repair.target, repair.link, process.platform === 'win32' ? 'junction' : 'dir')
    }
    if (!(await linksTo(repair.link, repair.target, process.platform))) {
      // The ordinary rebase can repair an old canonical link while artifacts stay available.
      const oldTargets = oldSkills.map((old) =>
        wholeName ? old : join(old, basename(repair.link))
      )
      if (
        (
          await Promise.all(oldTargets.map((path) => linksTo(repair.link, path, process.platform)))
        ).some(Boolean)
      ) {
        continue
      }
      throw new Error('The interrupted skill link needs review. Retry or roll back the move.')
    }
    for (const artifact of repair.artifacts) {
      await unlink(artifact)
    }
  }
  return [...repairs.values()]
}
