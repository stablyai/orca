import type { RefObject } from 'react'
import type { TextInputInstance } from 'react-native'
import { EyeOff, X } from 'lucide-react-native'
import { useMobileTranslation } from '../../../../i18n/use-mobile-translation'
import { IconButton } from '../../../../ui/components/IconButton'
import { Text } from '../../../../ui/components/Text'
import { Icon } from '../../../../ui/icon'
import { View } from '../../../../ui/primitives'
import { useUiColors } from '../../../../ui/theme/use-ui-colors'
import { DOCK_TAB_CLASS, DOCK_TAB_LINE_CLASS } from '../../input/mobile-native-chat-dock-classes'
import { MobileNativeChatQuoteTab } from '../quotes/MobileNativeChatQuoteTab'
import type { MobileNativeChatHiddenCharacters } from './use-mobile-native-chat-hidden-characters'
import { hiddenCharacterRemovalNotice } from '../../../../../../src/shared/text/prompt-hidden-characters'

/** The composer's top-edge tabs about text added from outside: the selected-reply quote offer and
 *  what hidden characters left the draft. */
export function MobileNativeChatEdgeTabs({
  value,
  onChangeText,
  fieldRef,
  hidden,
  editSession
}: {
  value: string
  onChangeText: (text: string) => void
  fieldRef: RefObject<TextInputInstance | null>
  hidden: MobileNativeChatHiddenCharacters
  /** A queued message being edited offers no quote. */
  editSession?: object
}): React.JSX.Element {
  const colors = useUiColors()
  const t = useMobileTranslation()
  return (
    <>
      {editSession ? null : (
        <MobileNativeChatQuoteTab
          value={value}
          fieldRef={fieldRef}
          onChangeText={(next) => onChangeText(hidden.stripEdit(value, next))}
        />
      )}
      {hidden.removal ? (
        <View
          className={DOCK_TAB_CLASS}
          testID="hidden-characters-tab"
          accessibilityLiveRegion="polite"
        >
          <View className={DOCK_TAB_LINE_CLASS}>
            <Icon icon={EyeOff} size={16} color={colors.mutedForeground} />
            <Text variant="caption" tone="muted" className="min-w-0 flex-1">
              {hiddenCharacterRemovalNotice(hidden.removal, t)}
            </Text>
            <IconButton
              icon={X}
              accessibilityLabel={t('chat.sendError.dismiss', 'Dismiss')}
              onPress={hidden.dismiss}
            />
          </View>
        </View>
      ) : null}
    </>
  )
}
