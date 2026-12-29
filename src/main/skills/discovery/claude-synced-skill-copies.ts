import { createHash } from 'node:crypto'
import { isClaudeSyncedSkillCopy } from '#shared/skills/discovery/claude-synced-skill'
import type { DiscoveredSkill } from '#shared/skills/discovery/skills'

/** Equal for account copies that may be one skill; only equal folders prove it. Undefined for every other skill. */
export function claudeSyncedCopyKey(
  skill: DiscoveredSkill,
  markdown: string | null
): string | undefined {
  if (markdown === null || !isClaudeSyncedSkillCopy(skill)) {
    return undefined
  }
  // Every home is the same user's; two projects' copies stay two rows.
  const scope = skill.sourceKind === 'home' ? '' : skill.rootPath
  return createHash('sha256').update(`${scope}\0${skill.name}\0${markdown}`).digest('hex')
}

/** Callers give an equal key, ending in `\0<folder digest>`, only to identical folders. One row per skill the signed-in accounts share; the row keeps every copy so deleting covers them all. */
export function mergeClaudeSyncedCopies(
  skillsByPath: ReadonlyMap<string, DiscoveredSkill>,
  copyKeyByPath: ReadonlyMap<string, string>
): DiscoveredSkill[] {
  const merged: DiscoveredSkill[] = []
  const copiesByKey = new Map<string, DiscoveredSkill[]>()
  for (const [path, skill] of skillsByPath) {
    const key = copyKeyByPath.get(path)
    if (key === undefined) {
      merged.push(skill)
      continue
    }
    const copies = copiesByKey.get(key)
    if (copies) {
      copies.push(skill)
    } else {
      copiesByKey.set(key, [skill])
    }
  }
  for (const [key, copies] of copiesByKey) {
    const newest = copies.reduce((a, b) => ((b.updatedAt ?? 0) > (a.updatedAt ?? 0) ? b : a))
    merged.push(
      copies.length === 1
        ? newest
        : {
            ...newest,
            providers: [...new Set(copies.flatMap((copy) => copy.providers))],
            rootPaths: [...new Set(copies.flatMap((copy) => copy.rootPaths ?? [copy.rootPath]))],
            skillFolders: copies.flatMap((copy) => copy.skillFolders ?? []),
            copies: copies.map(({ id, directoryPath, skillFilePath, updatedAt }) => ({
              id,
              directoryPath,
              skillFilePath,
              updatedAt,
              folderDigest: key.slice(key.lastIndexOf('\0') + 1)
            }))
          }
    )
  }
  return merged
}
