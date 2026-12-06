import type { ReactNode } from 'react'
import { MobileSlider } from '../components/controls/MobileSlider'
import type { Translate } from '../i18n/mobile-i18n'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import {
  defaultNativeChatTextSettings,
  NATIVE_CHAT_TEXT_SIZE_MAX,
  NATIVE_CHAT_TEXT_SIZE_MIN,
  type NativeChatLineSpacing
} from '../session/native-chat/preferences/native-chat-text-settings'
import { Text } from '../ui/components/Text'
import { View } from '../ui/primitives'

export function nativeChatLineSpacingSegments(
  t: Translate
): { value: NativeChatLineSpacing; label: string; testID: string }[] {
  return [
    {
      value: 'compact',
      label: t('settings.nativeChatText.spacingCompact', 'Compact'),
      testID: 'chat-text-spacing-compact'
    },
    {
      value: 'default',
      label: t('settings.nativeChatText.spacingDefault', 'Default'),
      testID: 'chat-text-spacing-default'
    },
    {
      value: 'relaxed',
      label: t('settings.nativeChatText.spacingRelaxed', 'Relaxed'),
      testID: 'chat-text-spacing-relaxed'
    }
  ]
}

export function nativeChatTextSizeLabel(size: number, t: Translate): string {
  return size === defaultNativeChatTextSettings().size
    ? t('settings.nativeChatText.sizeDefault', 'Default')
    : t('settings.nativeChatText.sizePoints', '{{size}} pt', { size })
}

/** A row whose control sits under its title, for controls too wide to share the line. */
export function StackedRow({
  title,
  value,
  children
}: {
  title: string
  value?: string
  children: ReactNode
}) {
  // ListRow's one-line row, with the control on its own line under the title.
  return (
    <View className="gap-2 px-4 py-[11px]">
      <View className="flex-row items-center justify-between gap-3">
        <Text className="min-w-0 shrink">{title}</Text>
        {value !== undefined ? <Text tone="muted">{value}</Text> : null}
      </View>
      {children}
    </View>
  )
}

/** The size slider between a small and a large "A". */
export function NativeChatTextSizeSlider({
  size,
  onValueChange,
  onSlidingComplete
}: {
  size: number
  onValueChange: (size: number) => void
  onSlidingComplete?: (size: number) => void
}) {
  const t = useMobileTranslation()
  return (
    <View className="flex-row items-center gap-2">
      <Text variant="footnote" tone="muted" importantForAccessibility="no">
        A
      </Text>
      <View className="flex-1">
        <MobileSlider
          value={size}
          min={NATIVE_CHAT_TEXT_SIZE_MIN}
          max={NATIVE_CHAT_TEXT_SIZE_MAX}
          onValueChange={onValueChange}
          onSlidingComplete={onSlidingComplete}
          accessibilityLabel={t('settings.nativeChatText.size', 'Text size')}
          accessibilityValueText={t('settings.nativeChatText.sizeSpoken', '{{size}} points', {
            size
          })}
          testID="chat-text-size"
        />
      </View>
      <Text variant="title" weight="regular" tone="muted" importantForAccessibility="no">
        A
      </Text>
    </View>
  )
}
