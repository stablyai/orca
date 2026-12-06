import { memo, useCallback, useMemo, useState } from 'react'
import { Modal } from 'react-native'
import { Maximize2, X } from 'lucide-react-native'
import type { NativeChatVisualDirective } from '../../../../../src/shared/native-chat/visuals/native-chat-visual-directive'
import { useWindowSafeAreaInsets } from '../../../layout/side-safe-area'
import { Bar } from '../../../ui/components/Bar'
import { IconButton } from '../../../ui/components/IconButton'
import { Text } from '../../../ui/components/Text'
import { Icon } from '../../../ui/icon'
import { ActivityIndicator, cn, MotionSurface, Pressable, View } from '../../../ui/primitives'
import { pressFillStyle } from '../../../ui/press'
import { useUiColors } from '../../../ui/theme/use-ui-colors'

const FRAME_CLASS = 'mb-2 overflow-hidden rounded-lg border-[0.5px] border-separator'
import type { MobileNativeChatVisualSource } from './mobile-native-chat-visual-read'
import { MOBILE_NATIVE_CHAT_VISUAL_INITIAL_HEIGHT } from './mobile-native-chat-visual-host-document'
import { MobileNativeChatVisualFrame } from './MobileNativeChatVisualFrame'
import { useMobileNativeChatVisual } from './use-mobile-native-chat-visual'
import type { MobileNativeChatVisualRender } from './mobile-native-chat-visual-context'
import { useMobileTranslation } from '../../../i18n/use-mobile-translation'

function MobileNativeChatVisualPlaceholder() {
  const colors = useUiColors()
  return (
    <View
      className={cn(FRAME_CLASS, 'items-center justify-center')}
      style={{ height: MOBILE_NATIVE_CHAT_VISUAL_INITIAL_HEIGHT }}
    >
      <ActivityIndicator size="small" color={colors.mutedForeground} />
    </View>
  )
}

export function useMobileNativeChatVisualRenderer(
  source: MobileNativeChatVisualSource | null
): MobileNativeChatVisualRender | null {
  return useMemo(
    () =>
      source
        ? (directive) => <MobileNativeChatVisual directive={directive} source={source} />
        : null,
    [source]
  )
}

export const MobileNativeChatVisual = memo(function MobileNativeChatVisual({
  directive,
  source
}: {
  directive: NativeChatVisualDirective
  source: MobileNativeChatVisualSource
}) {
  const colors = useUiColors()
  const t = useMobileTranslation()
  const { state, retry } = useMobileNativeChatVisual(source, directive.file)
  const [frameFailed, setFrameFailed] = useState(false)
  const [fullscreen, setFullscreen] = useState(false)
  const title = directive.title ?? t('chat.nativeChatVisual.defaultTitle', 'Visualization')
  const onFrameFailed = useCallback(() => {
    setFrameFailed(true)
    setFullscreen(false)
  }, [])
  const onRetry = useCallback(() => {
    setFrameFailed(false)
    retry()
  }, [retry])
  const closeFullscreen = useCallback(() => setFullscreen(false), [])

  if (state.kind === 'loading') {
    return <MobileNativeChatVisualPlaceholder />
  }
  if (state.kind === 'unavailable' || frameFailed) {
    return (
      <Pressable
        onPress={onRetry}
        accessibilityRole="button"
        accessibilityLabel={t('chat.nativeChatVisual.unavailable', 'Visualization unavailable')}
        accessibilityHint={t('chat.nativeChatVisual.retryHint', 'Tries to load it again')}
        className="mb-2 py-1 active:opacity-85"
      >
        <Text variant="caption" tone="muted">
          {t('chat.nativeChatVisual.unavailable', 'Visualization unavailable')}
        </Text>
      </Pressable>
    )
  }
  return (
    <View className={FRAME_CLASS}>
      <MobileNativeChatVisualFrame
        html={state.html}
        hasLocalImages={state.hasLocalImages}
        title={title}
        mode="inline"
        onFailed={onFrameFailed}
      />
      <Pressable
        onPress={() => setFullscreen(true)}
        accessibilityRole="button"
        accessibilityLabel={t(
          'chat.nativeChatVisual.openFullscreen',
          'Open {{title}} full screen',
          {
            title
          }
        )}
        hitSlop={8}
        className="absolute top-1 right-1"
      >
        {({ pressed }) => (
          <MotionSurface
            className="size-8 items-center justify-center rounded-md border-[0.5px] border-separator"
            style={pressFillStyle(pressed, colors.fillPressed, colors.card)}
          >
            <Icon icon={Maximize2} size={16} color={colors.mutedForeground} />
          </MotionSurface>
        )}
      </Pressable>
      {fullscreen ? (
        <MobileNativeChatVisualFullscreen
          html={state.html}
          hasLocalImages={state.hasLocalImages}
          title={title}
          onClose={closeFullscreen}
          onFailed={onFrameFailed}
        />
      ) : null}
    </View>
  )
})

function MobileNativeChatVisualFullscreen({
  html,
  hasLocalImages,
  title,
  onClose,
  onFailed
}: {
  html: string
  hasLocalImages: boolean
  title: string
  onClose: () => void
  onFailed: () => void
}) {
  const t = useMobileTranslation()
  const insets = useWindowSafeAreaInsets()
  return (
    <Modal visible animationType="slide" presentationStyle="fullScreen" onRequestClose={onClose}>
      <View
        className="flex-1 bg-background"
        style={{
          paddingTop: insets.top,
          paddingRight: insets.right,
          paddingBottom: insets.bottom,
          paddingLeft: insets.left
        }}
      >
        <Bar
          title={title}
          leading={
            <IconButton
              icon={X}
              accessibilityLabel={t('common.close', 'Close')}
              onPress={onClose}
            />
          }
          hairline
        />
        <MobileNativeChatVisualFrame
          html={html}
          hasLocalImages={hasLocalImages}
          title={title}
          mode="fullscreen"
          onFailed={onFailed}
        />
      </View>
    </Modal>
  )
}
