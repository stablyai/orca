import { getNativeChatAgentProfile } from '../../../../../../src/shared/native-chat/input/commands/native-chat-agent-profiles'
import { recordMobileNativeChatSkillPick } from '../drafts/mobile-native-chat-draft-store'
import { pruneMobileNativeChatDraftSkills } from '../drafts/mobile-native-chat-draft-inputs'
import type { MobileNativeChatComposerProps } from '../mobile-native-chat-composer-props'
import type { useMobileNativeChatComposerMenu } from './use-mobile-native-chat-composer-menu'

type MenuHandlers = Pick<
  Parameters<typeof useMobileNativeChatComposerMenu>[0],
  'onChangeText' | 'onPickSkill'
>

export function composerMenuDraftHandlers({
  editSession,
  draftScopeKey,
  agent,
  onChangeText,
  onPickSkill,
  sendSurfaceId
}: Pick<
  MobileNativeChatComposerProps,
  'editSession' | 'draftScopeKey' | 'agent' | 'onChangeText' | 'onPickSkill' | 'sendSurfaceId'
>): MenuHandlers {
  return {
    onChangeText: (text) => {
      if (editSession && draftScopeKey) {
        pruneMobileNativeChatDraftSkills(
          draftScopeKey,
          text,
          getNativeChatAgentProfile(agent)?.skillPrefix ?? '/'
        )
      }
      onChangeText(text)
    },
    onPickSkill: (skill, atCommandPosition) => {
      onPickSkill?.({ name: skill.token.slice(1), token: skill.token, path: skill.path })
      if (!editSession) {
        recordMobileNativeChatSkillPick(sendSurfaceId, skill, atCommandPosition)
      }
    }
  }
}
