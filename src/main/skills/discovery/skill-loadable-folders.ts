import { skillDirectoryName } from '#shared/native-chat/input/composer/native-chat-reported-skill'
import type { DiscoveredSkill } from '#shared/skills/discovery/skills'

// OpenCode's skill-scan.ts skips these and stops below a folder that holds a SKILL.md.
const SKIPPED_FOLDER = /^(?:\..*|node_modules|venv|__pycache__)$/

/** The skill folders under one root that OpenCode's scan reaches. */
export function loadableSkillFolders(
  rootPath: string,
  directoryPaths: Iterable<string>,
  pathApi: { relative: (from: string, to: string) => string; sep: string }
): Set<string> {
  const segmentsByPath = new Map<string, string[]>()
  for (const path of directoryPaths) {
    segmentsByPath.set(path, pathApi.relative(rootPath, path).split(pathApi.sep).filter(Boolean))
  }
  const skillFolders = new Set(
    [...segmentsByPath.values()].map((segments) => segments.join(pathApi.sep))
  )
  const loadable = new Set<string>()
  for (const [path, segments] of segmentsByPath) {
    const reached = segments.every(
      (segment, index) =>
        !SKIPPED_FOLDER.test(segment) &&
        !skillFolders.has(segments.slice(0, index).join(pathApi.sep))
    )
    if (reached) {
      loadable.add(path)
    }
  }
  return loadable
}

/** Leaves out folders that only repeat the name and main folder, which is what a missing list means. */
export function skillFoldersCopy(
  skill: Pick<DiscoveredSkill, 'name' | 'directoryPath'>,
  folders: DiscoveredSkill['skillFolders']
): Pick<DiscoveredSkill, 'skillFolders'> {
  const mainFolder = skillDirectoryName(skill)
  return folders?.some(({ name }) => name !== skill.name || name !== mainFolder)
    ? { skillFolders: folders }
    : {}
}
