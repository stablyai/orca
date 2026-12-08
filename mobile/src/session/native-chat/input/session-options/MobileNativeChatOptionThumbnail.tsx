import { useState } from 'react'
import { Platform, type TextStyle } from 'react-native'
import { MobileEdgeFade } from '../../../../components/list/MobileEdgeFade'
import { useMobileTranslation } from '../../../../i18n/use-mobile-translation'
import { useReduceMotion } from '../../../../platform/accessibility/use-reduced-motion'
import { Text } from '../../../../ui/components/Text'
import { MotionSurface, Pressable, View } from '../../../../ui/primitives'
import { pressScaleStyle } from '../../../../ui/press'

const MAX_HEIGHT = 96 - 8 * 2

// Native rows measure absolute Text intrinsically; the web needs an explicit intrinsic CSS width.
const WEB_INTRINSIC_TEXT =
  Platform.OS === 'web'
    ? {
        whiteSpace: 'pre' as const,
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: RN Web accepts intrinsic CSS widths; this branch never reaches native.
        width: 'max-content' as TextStyle['width']
      }
    : null

export function MobileNativeChatOptionThumbnail({
  label,
  preview,
  onPress
}: {
  label: string
  preview: string
  onPress: () => void
}): React.JSX.Element {
  return (
    <MeasuredPreviewThumbnail key={preview} label={label} preview={preview} onPress={onPress} />
  )
}

function MeasuredPreviewThumbnail({
  label,
  preview,
  onPress
}: {
  label: string
  preview: string
  onPress: () => void
}): React.JSX.Element {
  const t = useMobileTranslation()
  const reduceMotion = useReduceMotion()
  const [width, setWidth] = useState(0)
  const [bounds, setBounds] = useState<{ width: number; height: number } | null>(null)
  const scale = bounds && width > 0 ? Math.min(1, width / Math.max(1, bounds.width)) : 0
  const height = bounds && width > 0 ? Math.min(MAX_HEIGHT, bounds.height * scale) : MAX_HEIGHT

  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={t('chat.ask.optionPreview', '{{option}} preview', { option: label })}
      onPress={onPress}
    >
      {({ pressed }) => (
        <MotionSurface
          className="min-h-11 overflow-hidden rounded-md border border-separator bg-card p-2"
          style={pressScaleStyle(pressed, reduceMotion)}
        >
          <View
            pointerEvents="none"
            onLayout={(event) => setWidth(event.nativeEvent.layout.width)}
            className="relative flex-row overflow-hidden"
            style={{ height }}
            accessibilityElementsHidden
            importantForAccessibility="no-hide-descendants"
          >
            <Text
              allowFontScaling={false}
              onLayout={(event) => {
                const { width, height } = event.nativeEvent.layout
                setBounds((previous) =>
                  previous?.width === width && previous.height === height
                    ? previous
                    : { width, height }
                )
              }}
              variant="mono"
              className="absolute top-0 left-0 origin-top-left"
              style={[WEB_INTRINSIC_TEXT, { transform: [{ scale }] }]}
            >
              {preview}
            </Text>
            {height >= MAX_HEIGHT ? <MobileEdgeFade edge="bottom" /> : null}
          </View>
          <Text
            variant="caption"
            weight="semibold"
            tone="muted"
            className="absolute right-1 bottom-1 rounded-full bg-fill px-2"
          >
            {t('chat.ask.viewPreview', 'View')}
          </Text>
        </MotionSurface>
      )}
    </Pressable>
  )
}
