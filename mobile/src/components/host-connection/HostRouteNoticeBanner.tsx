import type { ReactNode } from 'react'
import { useReduceMotion } from '../../platform/accessibility/use-reduced-motion'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { Text } from '../../ui/components/Text'
import { ClearGlyph, CloseGlyph, InfoGlyph } from '../../ui/glyphs'
import { Icon } from '../../ui/icon'
import { cn, MotionSurface, Pressable, View } from '../../ui/primitives'
import { pressScaleStyle } from '../../ui/press'
import { useUiColors } from '../../ui/theme/use-ui-colors'

// Paper's Banner. Its 20 pt action line and ✕ take real 44 pt boxes, since the page ignores hitSlop.
// A notice reports a vanished target in info, a failure refuses an action in danger.
// Announce inserted banners: failure uses alert/assertive, notice uses polite live region (RN has no status role).
export function HostRouteNoticeBanner({
  message,
  tone = 'notice',
  action,
  onDismiss,
  leading
}: {
  message: string
  /** A mark before the message, e.g. a status dot; replaces the tone icon. */
  leading?: ReactNode
  tone?: 'notice' | 'failure'
  action?: { label: string; onPress: () => void }
  onDismiss?: () => void
}) {
  const colors = useUiColors()
  const reduceMotion = useReduceMotion()
  const t = useMobileTranslation()
  const failure = tone === 'failure'
  return (
    <View className="px-4 py-2">
      <View
        className={cn(
          'flex-row gap-3 rounded-lg px-4 py-3',
          failure ? 'bg-danger-subtle' : 'bg-info-subtle'
        )}
        accessibilityRole={failure ? 'alert' : undefined}
        accessibilityLiveRegion={failure ? 'assertive' : 'polite'}
      >
        {leading ?? (
          <Icon
            icon={failure ? ClearGlyph : InfoGlyph}
            size={20}
            color={failure ? colors.dangerText : colors.infoText}
          />
        )}
        <View className="min-w-0 flex-1 basis-0 gap-1">
          <Text variant="subhead">{message}</Text>
          {action ? (
            <View className="pt-1">
              <Pressable
                onPress={action.onPress}
                accessibilityRole="button"
                className="-m-3 self-start p-3"
              >
                {({ pressed }) => (
                  <MotionSurface style={pressScaleStyle(pressed, reduceMotion)}>
                    <Text variant="subhead" weight="semibold">
                      {action.label}
                    </Text>
                  </MotionSurface>
                )}
              </Pressable>
            </View>
          ) : null}
        </View>
        {onDismiss ? (
          <Pressable
            onPress={onDismiss}
            accessibilityRole="button"
            accessibilityLabel={t(
              'components.hostRouteNoticeBanner.dismissNotice',
              'Dismiss notice'
            )}
            className="-m-3 self-start p-3"
          >
            {({ pressed }) => (
              <MotionSurface style={pressScaleStyle(pressed, reduceMotion)}>
                <Icon icon={CloseGlyph} size={20} color={colors.mutedForeground} />
              </MotionSurface>
            )}
          </Pressable>
        ) : null}
      </View>
    </View>
  )
}
