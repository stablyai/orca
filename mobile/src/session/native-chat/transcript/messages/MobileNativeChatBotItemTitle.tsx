import { Text } from 'react-native'
import { useMobileTranslation } from '../../../../i18n/use-mobile-translation'
import { useThemedStyles } from '../../../../theme/themed-styles'
import {
  botItemsCardType,
  mobileNativeChatBotItemNoteStyles as stylesSheet
} from './mobile-native-chat-bot-item-note-styles'

/** An item row's title. A screen reader opens the item from it, its press reaching the row: were the row
 *  itself the button, the chat link and Reply inside it could not be reached. */
export function MobileNativeChatBotItemTitle({
  title,
  status,
  opens,
  lines,
  fontScale
}: {
  title: string
  /** Said with the title when only the row's icon shows it. */
  status?: string
  opens: boolean
  lines: number
  fontScale: number
}): React.JSX.Element {
  const styles = useThemedStyles(stylesSheet)
  const t = useMobileTranslation()
  return (
    <Text
      accessibilityRole={opens ? 'button' : undefined}
      accessibilityLabel={status ? `${title}, ${status}` : undefined}
      accessibilityHint={opens ? t('bots.items.chat.opensInItems', 'Opens in Items') : undefined}
      numberOfLines={lines}
      style={[styles.title, botItemsCardType(fontScale).title]}
    >
      {title}
    </Text>
  )
}
