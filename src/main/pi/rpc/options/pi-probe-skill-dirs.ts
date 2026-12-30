import type { LinkedSkills } from '../../../native-chat/native-chat-skill-roots'

/** Skill folders the sessionless probe must pass as --skill to match the chat launch. */
export function piProbeSkillDirs(input: {
  ownSkills: readonly string[]
  linked: LinkedSkills
}): string[] {
  const linkedRoot = input.linked.projects.length > 0 ? input.linked.root : null
  return [...input.ownSkills, ...(linkedRoot ? [linkedRoot.skillsRoot] : [])]
}
