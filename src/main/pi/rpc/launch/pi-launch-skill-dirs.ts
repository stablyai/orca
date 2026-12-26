// Why a side module: rpc-launch-resolution sits at its max-lines cap, and only it reads this.

import type { NativeChatVisualsLaunch } from '../../../native-chat/conversation-files/native-chat-visuals-delivery'
import type { NativeChatSkillRoot } from '../../../native-chat/native-chat-skill-roots'
import type { StructuredAgentLaunchBasis } from '../../../runtime/agent-session/launch/structured-agent-launch-composition'

/** The chat's skill dirs: visuals, a2ui, the bot's own skills, then the linked folder. */
export async function piLaunchSkillDirs(
  visuals: NativeChatVisualsLaunch | null,
  linkedRoot: NativeChatSkillRoot | null,
  basis: Pick<StructuredAgentLaunchBasis, 'a2ui' | 'ownSkills'>
): Promise<string[]> {
  const a2ui = await basis.a2ui()
  // A bot's own skills too: Pi skips its home's .agents/skills links until the user trusts the
  // folder, and drops a skill it reaches both ways because both resolve to the same file.
  return [
    ...(visuals ? [visuals.skill.skillsRoot] : []),
    ...(a2ui ? [a2ui.skillsRoot] : []),
    ...(await basis.ownSkills()),
    ...(linkedRoot ? [linkedRoot.skillsRoot] : [])
  ]
}
