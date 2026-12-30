import { waitForPromiseWithSignal } from '#shared/concurrency/abort-signal-reason'
import type { LinkedSkills } from '../../../native-chat/native-chat-skill-roots'

/** Skill folders the sessionless probe must pass as --skill to match the chat launch. */
export function piProbeSkillDirs(input: {
  ownSkills: readonly string[]
  linked: LinkedSkills
}): string[] {
  const linkedRoot = input.linked.projects.length > 0 ? input.linked.root : null
  return [...input.ownSkills, ...(linkedRoot ? [linkedRoot.skillsRoot] : [])]
}

const NO_LINKED_SKILLS: LinkedSkills = { root: null, projects: [], codeWork: 'workers' }

/** Resolve the bot's skill folders within the scan signal so a stuck resolver releases admission. */
export async function resolvePiProbeSkillDirs(input: {
  resolveOwnSkills?: () => Promise<readonly string[]>
  resolveLinkedSkills?: () => Promise<LinkedSkills>
  signal: AbortSignal
}): Promise<string[]> {
  const [ownSkills, linked] = await waitForPromiseWithSignal(
    Promise.all([
      input.resolveOwnSkills?.() ?? Promise.resolve([]),
      input.resolveLinkedSkills?.() ?? Promise.resolve(NO_LINKED_SKILLS)
    ]),
    input.signal
  )
  return piProbeSkillDirs({ ownSkills, linked })
}
