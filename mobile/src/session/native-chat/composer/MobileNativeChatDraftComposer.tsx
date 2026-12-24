import { Text, View } from 'react-native'
import { useThemedStyles } from '../../../theme/themed-styles'
import { stylesSheet } from '../mobile-native-chat-view-styles'
import { useMobileTranslation } from '../../../i18n/use-mobile-translation'
import { MobileNativeChatComposer } from './MobileNativeChatComposer'
import type { MobileNativeChatComposerProps } from './mobile-native-chat-composer-props'
import { useMobileNativeChatDraft } from './drafts/mobile-native-chat-draft-store'

export function MobileNativeChatDraftComposer({
  draftKey,
  readOnly,
  ...props
}: Omit<MobileNativeChatComposerProps, 'value'> & {
  draftKey: string | null
}): React.JSX.Element {
  const t = useMobileTranslation()
  const styles = useThemedStyles(stylesSheet)
  const hint = readOnly
    ? t('session.nativeChatView.sendInRoom', 'Send messages in the group chat.')
    : props.placeholder
  const draft = useMobileNativeChatDraft(draftKey)
  return (
    <>
      {readOnly && draft ? (
        <View style={styles.inputLockStatusRow}>
          <Text style={styles.inputLockStatus}>{hint}</Text>
        </View>
      ) : null}
      <MobileNativeChatComposer
        {...props}
        value={draft}
        readOnly={readOnly}
        disabled={readOnly || props.disabled}
        placeholder={hint}
      />
    </>
  )
}
