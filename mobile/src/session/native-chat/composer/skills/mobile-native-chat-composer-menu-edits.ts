import { getNativeChatAgentProfile } from '../../../../../../src/shared/native-chat/input/commands/native-chat-agent-profiles'
import { pruneMobileNativeChatDraftSkills } from '../drafts/mobile-native-chat-draft-inputs'
import { recordMobileNativeChatSkillPick } from '../drafts/mobile-native-chat-draft-store'
import type { MobileNativeChatComposerProps } from '../mobile-native-chat-composer-props'

/** What the composer menu does with an edit and a skill pick: a queued message being edited drops
 *  the skills its text no longer names, and a new message remembers the skills picked for it. */
export function mobileNativeChatComposerMenuEdits(
  props: Pick<
    MobileNativeChatComposerProps,
    'editSession' | 'draftScopeKey' | 'agent' | 'onChangeText' | 'onPickSkill' | 'sendSurfaceId'
  >
) {
  const { editSession, draftScopeKey, agent, onChangeText, onPickSkill, sendSurfaceId } = props
  return {
    onChangeText: (text: string) => {
      if (editSession && draftScopeKey) {
        pruneMobileNativeChatDraftSkills(
          draftScopeKey,
          text,
          getNativeChatAgentProfile(agent)?.skillPrefix ?? '/'
        )
      }
      onChangeText(text)
    },
    onPickSkill: (skill: { token: string; path?: string }) => {
      if (onPickSkill && skill.path) {
        onPickSkill({ name: skill.token.slice(1), path: skill.path })
      }
      if (!editSession) {
        recordMobileNativeChatSkillPick(sendSurfaceId, skill)
      }
    }
  }
}
