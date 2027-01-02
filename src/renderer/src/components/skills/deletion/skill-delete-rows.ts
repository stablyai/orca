import { relativePathInsideRoot } from '#shared/file-access/cross-platform-path'
import type { SkillDeletePlan } from '#shared/skills/deletion/skill-delete-contract'
import type { DiscoveredSkill, DiscoveredSkillCopy } from '#shared/skills/discovery/skills'
import { parentDirectory } from './skill-delete-copy'

/** What the user sees as one skill: a selected list row, or one that goes along unselected. */
export type SkillDeleteRow = { name: string; ids: Set<string> }

export function skillCopies(skill: DiscoveredSkill): readonly DiscoveredSkillCopy[] {
  return skill.copies ?? [skill]
}

/** One row per selected skill, then one per skill stored in its folder, however many accounts hold a copy. */
export function skillDeleteRows(
  skills: readonly DiscoveredSkill[],
  plan: SkillDeletePlan
): SkillDeleteRow[] {
  const selected = skills.map((skill) => ({
    name: skill.name,
    ids: new Set(skillCopies(skill).map((copy) => copy.id))
  }))
  const rowById = new Map(selected.flatMap((row, index) => [...row.ids].map((id) => [id, index])))
  const folders = plan.skills.flatMap((entry) => {
    const row = rowById.get(entry.id)
    return row === undefined ? [] : [{ row, path: parentDirectory(entry.canonicalPath) }]
  })
  const along = new Map<string, SkillDeleteRow>()
  for (const { id, name, canonicalPath } of plan.skills) {
    if (rowById.has(id)) {
      continue
    }
    const holder = folders.find(({ path }) => relativePathInsideRoot(path, canonicalPath) !== null)
    const key = holder
      ? `${holder.row}\0${relativePathInsideRoot(holder.path, canonicalPath)}`
      : canonicalPath
    const row = along.get(key) ?? { name, ids: new Set() }
    along.set(key, row)
    row.ids.add(id)
  }
  return [...selected, ...along.values()]
}

/** The rows with at least one of `entries`. */
export function skillDeleteRowsIn(
  rows: readonly SkillDeleteRow[],
  entries: readonly { id: string }[]
): SkillDeleteRow[] {
  const ids = new Set(entries.map((entry) => entry.id))
  return rows.filter((row) => [...row.ids].some((id) => ids.has(id)))
}
