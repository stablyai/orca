// The chat text sheet a shared agent's chat menu opens: size and line spacing, saved as the session's own.
import { ListGroup } from '../../components/list/ListGroup'
import { SheetHeader } from '../../components/nav-bar/SheetHeader'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import {
  nativeChatLineSpacingSegments,
  NativeChatTextSizeSlider,
  nativeChatTextSizeLabel,
  StackedRow
} from '../../settings/native-chat-text-controls'
import { ListRow } from '../../ui/components/ListRow'
import { SegmentedControl } from '../../ui/components/SegmentedControl'
import { View } from '../../ui/primitives'
import {
  updateNativeChatTextSettings,
  useNativeChatTextSettings
} from '../../session/native-chat/preferences/native-chat-text-settings'

export function ChatTextSheet({ onDone, onMore }: { onDone: () => void; onMore: () => void }) {
  const t = useMobileTranslation()
  const settings = useNativeChatTextSettings()
  return (
    <>
      <SheetHeader
        title={t('session.textSizeSheet.chatTitle', 'Chat text')}
        trailing={{ label: t('common.done', 'Done'), onPress: onDone }}
      />
      <ListGroup>
        <StackedRow
          key="size"
          title={t('session.textSizeSheet.size', 'Size')}
          value={nativeChatTextSizeLabel(settings.size, t)}
        >
          {/* Each step saves, so the chat behind follows the drag. */}
          <NativeChatTextSizeSlider
            size={settings.size}
            onValueChange={(size) => void updateNativeChatTextSettings({ size })}
          />
        </StackedRow>
        <View key="spacing" className="px-4 py-3">
          <SegmentedControl
            segments={nativeChatLineSpacingSegments(t)}
            selected={settings.lineSpacing}
            onSelect={(lineSpacing) => void updateNativeChatTextSettings({ lineSpacing })}
          />
        </View>
        <ListRow
          key="more"
          title={t('session.textSizeSheet.moreChat', 'More text settings')}
          navigates
          onPress={() => onMore()}
        />
      </ListGroup>
    </>
  )
}
