import { posix as pathPosix, win32 as pathWin32 } from 'node:path'
import type { SkillDeletePlanEntry } from '#shared/skills/deletion/skill-delete-contract'
import {
  normalizedSkillPath,
  type SkillPathSemantics
} from '#shared/skills/paths/skill-path-containment'

/** Looks up the entries whose removed folder holds a path, innermost first. */
export function enclosingSkillsIn(
  entries: readonly SkillDeletePlanEntry[],
  semantics: SkillPathSemantics
): (path: string) => SkillDeletePlanEntry[] {
  const { dirname } = semantics.sep === '\\' ? pathWin32 : pathPosix
  const byFolder = new Map<string, SkillDeletePlanEntry>()
  for (const entry of entries) {
    const folder = entry.placements.find((placement) => placement.kind === 'canonical')
    if (folder) {
      byFolder.set(normalizedSkillPath(folder.path, semantics), entry)
      byFolder.set(normalizedSkillPath(dirname(entry.canonicalPath), semantics), entry)
    }
  }
  return (path) => {
    const enclosing: SkillDeletePlanEntry[] = []
    let child = normalizedSkillPath(path, semantics)
    for (let folder = dirname(child); folder !== child; folder = dirname(folder)) {
      const entry = byFolder.get(folder)
      if (entry) {
        enclosing.push(entry)
      }
      child = folder
    }
    return enclosing
  }
}

/** `changed` plus every folder holding a kept skill, or that skill is deleted after all, and its copies. */
export function keptWithChangedSkills(
  changed: readonly SkillDeletePlanEntry[],
  enclosingSkills: (path: string) => SkillDeletePlanEntry[],
  copiesOf: (entry: SkillDeletePlanEntry) => SkillDeletePlanEntry[],
  semantics: SkillPathSemantics
): Set<SkillDeletePlanEntry> {
  const { dirname } = semantics.sep === '\\' ? pathWin32 : pathPosix
  const kept = new Set(changed)
  // Entries added on the way are visited too.
  for (const entry of kept) {
    for (const other of [...enclosingSkills(dirname(entry.canonicalPath)), ...copiesOf(entry)]) {
      kept.add(other)
    }
  }
  return kept
}

/** One removal per outermost folder; one holding another removal's link goes after that link. */
export function groupNestedSkills(
  entries: readonly SkillDeletePlanEntry[],
  semantics: SkillPathSemantics
): { entry: SkillDeletePlanEntry; nested: SkillDeletePlanEntry[] }[] {
  const { dirname } = semantics.sep === '\\' ? pathWin32 : pathPosix
  const enclosingSkills = enclosingSkillsIn(entries, semantics)
  const nestedByOuter = new Map<SkillDeletePlanEntry, SkillDeletePlanEntry[]>()
  const last = new Set<SkillDeletePlanEntry>()
  for (const entry of entries) {
    const outer = entry.blocked ? undefined : enclosingSkills(dirname(entry.canonicalPath)).at(-1)
    const group = outer ?? entry
    const nested = nestedByOuter.get(group) ?? []
    nestedByOuter.set(group, outer ? [...nested, entry] : nested)
    for (const { path } of entry.placements) {
      const holder = enclosingSkills(path).at(-1)
      if (holder && holder !== group) {
        last.add(holder)
      }
    }
  }
  return [...nestedByOuter]
    .map(([entry, nested]) => ({ entry, nested }))
    .sort((left, right) => Number(last.has(left.entry)) - Number(last.has(right.entry)))
}
