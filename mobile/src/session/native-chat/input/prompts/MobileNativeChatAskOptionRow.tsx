import { Check } from 'lucide-react-native'
import { MobileNativeChatOptionThumbnail } from '../session-options/MobileNativeChatOptionThumbnail'
import { ASK_CLASS } from './MobileNativeChatAsk.styles'
import { useMobileTranslation } from '../../../../i18n/use-mobile-translation'
import { StatusBadge } from '../../../../ui/components/Badge'
import { Text } from '../../../../ui/components/Text'
import { Icon } from '../../../../ui/icon'
import { cn, MotionSurface, Pressable, View } from '../../../../ui/primitives'
import { pressFillStyle } from '../../../../ui/press'
import { useUiColors } from '../../../../ui/theme/use-ui-colors'
import { nativeChatQuestionOptionLabel } from '../../../../../../src/shared/native-chat/input/questions/native-chat-question-option-label'

/** One choice in the card's group: a radio (or a check for pick-several), its title and hint. */
export function MobileNativeChatAskOptionRow({
  label,
  description,
  recommended,
  preview,
  onPreview,
  selected,
  multi,
  disabled,
  onPress
}: {
  label: string
  description?: string
  recommended?: boolean
  /** Read-only inspection is separate from choosing the option. */
  preview?: string
  onPreview?: () => void
  selected: boolean
  multi?: boolean
  disabled: boolean
  onPress: () => void
}): React.JSX.Element {
  const colors = useUiColors()
  const t = useMobileTranslation()
  const hasPreview = Boolean(preview && onPreview)
  // Agents mark their pick inline ("Tabs (Recommended)"); the answer keeps the full label.
  const shown = nativeChatQuestionOptionLabel(label)
  return (
    <View>
      <Pressable
        accessibilityRole={multi ? 'checkbox' : 'radio'}
        accessibilityState={{ checked: selected, disabled }}
        disabled={disabled}
        onPress={onPress}
      >
        {({ pressed }) => (
          <MotionSurface
            className={cn(ASK_CLASS.row, description ? ASK_CLASS.rowTwoLine : null)}
            style={pressFillStyle(pressed, colors.fillPressed)}
          >
            {/* A radio, or a check for pick-several: a 1.5 ring, filled in foreground once chosen. */}
            <View
              className={cn(
                'size-5 items-center justify-center border-[1.5px]',
                multi ? 'rounded-sm' : 'rounded-full',
                selected ? 'border-foreground' : 'border-muted-foreground',
                selected && multi && 'bg-foreground'
              )}
            >
              {selected ? (
                multi ? (
                  <Icon icon={Check} size={16} color={colors.background} strokeWidth={2} />
                ) : (
                  <View className="size-2.5 rounded-full bg-foreground" />
                )
              ) : null}
            </View>
            <View className={ASK_CLASS.rowBody}>
              <View className="flex-row flex-wrap items-center gap-x-1.5 gap-y-0.5">
                <Text weight="medium" className="shrink">
                  {shown.shown}
                </Text>
                {recommended || shown.recommended ? (
                  <StatusBadge label={t('chat.ask.recommended', 'Recommended')} tone="success" />
                ) : null}
              </View>
              {/* A tap only picks (Send answers), so the picked row shows its whole hint. */}
              {description ? (
                <Text variant="subhead" tone="muted" numberOfLines={selected ? undefined : 3}>
                  {description}
                </Text>
              ) : null}
            </View>
          </MotionSurface>
        )}
      </Pressable>
      {hasPreview ? (
        <View className="mr-4 mb-3 ml-12">
          <MobileNativeChatOptionThumbnail label={label} preview={preview!} onPress={onPreview!} />
        </View>
      ) : null}
    </View>
  )
}
