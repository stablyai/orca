import { getNativeChatAgentProfile } from '../../../../../../src/shared/native-chat/input/commands/native-chat-agent-profiles'
import { pruneMobileNativeChatDraftSkills } from '../drafts/mobile-native-chat-draft-inputs'
import { recordMobileNativeChatSkillPick } from '../drafts/mobile-native-chat-draft-store'
import type { MobileNativeChatComposerProps } from '../mobile-native-chat-composer-props'

type SkillPick = { token: string; path?: string }

/** The composer menu's text and skill-pick callbacks: an edit drops the skills its text no longer
 *  names, and a new message remembers the skills picked for it. */
export function mobileNativeChatComposerSkillCallbacks(
  composer: Pick<
    MobileNativeChatComposerProps,
    'draftScopeKey' | 'agent' | 'sendSurfaceId' | 'onChangeText' | 'onPickSkill'
  > & { editing: boolean }
): { onChangeText: (text: string) => void; onPickSkill: (skill: SkillPick) => void } {
  const { editing, draftScopeKey, agent, sendSurfaceId, onChangeText, onPickSkill } = composer
  return {
    onChangeText: (text) => {
      if (editing && draftScopeKey) {
        pruneMobileNativeChatDraftSkills(
          draftScopeKey,
          text,
          getNativeChatAgentProfile(agent)?.skillPrefix ?? '/'
        )
      }
      onChangeText(text)
    },
    onPickSkill: (skill) => {
      if (onPickSkill && skill.path) {
        onPickSkill({ name: skill.token.slice(1), path: skill.path })
      }
      if (!editing) {
        recordMobileNativeChatSkillPick(sendSurfaceId, skill)
      }
    }
  }
}
