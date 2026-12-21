import { isBotGroupMemberSession } from '../../../../../src/shared/bots/bot-group'
import { useMobileTranslation } from '../../../i18n/use-mobile-translation'
import { MobileNativeChatComposer } from './MobileNativeChatComposer'
import type { MobileNativeChatComposerProps } from './mobile-native-chat-composer-props'
import { useMobileNativeChatDraft } from './drafts/mobile-native-chat-draft-store'

export function MobileNativeChatDraftComposer({
  draftKey,
  sessionId,
  ...props
}: Omit<MobileNativeChatComposerProps, 'value'> & {
  draftKey: string | null
  sessionId: string | null
}): React.JSX.Element {
  const t = useMobileTranslation()
  const member = isBotGroupMemberSession(sessionId)
  const draft = useMobileNativeChatDraft(draftKey)
  return (
    <MobileNativeChatComposer
      {...props}
      value={draft}
      readOnly={member}
      disabled={member || props.disabled}
      placeholder={
        member
          ? t('session.nativeChatView.sendInRoom', 'Send messages in the group chat.')
          : props.placeholder
      }
    />
  )
}
