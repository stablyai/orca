import { useEffect, useRef, useState, type ReactNode } from 'react'
import { Animated, Easing, StyleSheet } from 'react-native'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { Spinner } from '../../ui/components/Progress'
import { Text } from '../../ui/components/Text'
import { View } from '../../ui/primitives'

const TABULAR_NUMS = { fontVariant: ['tabular-nums' as const] }

// Ease in to hold opacity while the compositor catches up with the reported renderer paint; linear fade exposed two bare-surface frames.
export const SHELL_PAGE_COVER_FADE_MS = 100

// Keep indicator and caption layout fixed so waiting screens share the same label height.
export function ShellWaitingFrame({
  label,
  indicator,
  caption
}: {
  label: string
  indicator?: ReactNode
  caption?: string
}) {
  return (
    <>
      <View className="h-5 justify-center">
        {indicator ?? (
          <View accessible accessibilityRole="progressbar" accessibilityLabel={label}>
            <Spinner />
          </View>
        )}
      </View>
      <View className="self-stretch">
        <Text variant="subhead" tone="muted" className="mt-3 text-center">
          {label}
        </Text>
        {/* Out of flow, so frames with and without a caption centre at the same height. */}
        {caption !== undefined && (
          <Text
            variant="caption"
            tone="muted"
            className="absolute top-full right-0 left-0 mt-2 text-center"
            style={TABULAR_NUMS}
          >
            {caption}
          </Text>
        )}
      </View>
    </>
  )
}

// Cover the mounted view until first paint, not ready; keep it noninteractive so a missing report cannot block an otherwise usable page.
export function ShellPageCover({ visible }: { visible: boolean }) {
  const t = useMobileTranslation()
  const opacity = useRef(new Animated.Value(1)).current
  const [mounted, setMounted] = useState(visible)

  useEffect(() => {
    if (visible) {
      opacity.setValue(1)
      setMounted(true)
      return
    }
    const fade = Animated.timing(opacity, {
      toValue: 0,
      duration: SHELL_PAGE_COVER_FADE_MS,
      easing: Easing.in(Easing.quad),
      useNativeDriver: true
    })
    // Unmount on animation completion; a platform-shortened fade must not strand an opaque cover, and a missing callback leaves an inert transparent one.
    fade.start(({ finished }) => {
      if (finished) {
        setMounted(false)
      }
    })
    return () => {
      fade.stop()
    }
  }, [opacity, visible])

  if (!mounted) {
    return null
  }
  return (
    <Animated.View
      style={[StyleSheet.absoluteFill, { opacity }]}
      testID="mobile-web-shell-cover"
      pointerEvents="none"
    >
      <View className="flex-1 items-center justify-center bg-background px-4">
        <ShellWaitingFrame
          label={t('webShell.shellStateScreen.openingWorkspace', 'Opening workspace')}
        />
      </View>
    </Animated.View>
  )
}
