import { useReduceMotion } from '../../platform/accessibility/use-reduced-motion'
import { ClearGlyph, CloseGlyph, InfoGlyph, SuccessGlyph, WarningGlyph } from '../glyphs'
import { Icon, type UiIcon } from '../icon'
import { cn, MotionSurface, Pressable, View } from '../primitives'
import { pressScaleStyle } from '../press'
import type { UiColorName } from '../theme/tokens'
import { useUiColors } from '../theme/use-ui-colors'
import { Text, type TextTone } from './Text'

// Paper Components › Banner (Primer Banner, Radix Callout soft, Geist Note). At the top of the page
// or section it's about, one per page: quiet *-text on *-subtle. Persistent errors go here, not in
// a toast; success only when the result is delayed or persistent.

export type BannerTone = 'info' | 'warning' | 'danger' | 'success'

export type BannerProps = {
  tone: BannerTone
  title: string
  body?: string
  action?: { label: string; onPress: () => void; testID?: string }
  // Draws the trailing ✕. Danger banners are critical and never take one.
  onDismiss?: () => void
  dismissAccessibilityLabel?: string
  className?: string
}

const TONE: Record<BannerTone, { fill: string; text: TextTone; color: UiColorName; icon: UiIcon }> =
  {
    info: { fill: 'bg-info-subtle', text: 'info', color: 'infoText', icon: InfoGlyph },
    warning: {
      fill: 'bg-warning-subtle',
      text: 'warning',
      color: 'warningText',
      icon: WarningGlyph
    },
    danger: { fill: 'bg-danger-subtle', text: 'danger', color: 'dangerText', icon: ClearGlyph },
    success: {
      fill: 'bg-success-subtle',
      text: 'success',
      color: 'successText',
      icon: SuccessGlyph
    }
  }

// The 20 icons grow to a 44 touch box.
const HIT_SLOP = 12

export function Banner({
  tone,
  title,
  body,
  action,
  onDismiss,
  dismissAccessibilityLabel,
  className
}: BannerProps) {
  const colors = useUiColors()
  const reduceMotion = useReduceMotion()
  const look = TONE[tone]
  const dismissible = onDismiss !== undefined && tone !== 'danger'
  return (
    <View
      accessibilityLiveRegion="polite"
      className={cn('flex-row gap-3 rounded-lg px-4 py-3', look.fill, className)}
    >
      <Icon icon={look.icon} size={20} color={colors[look.color]} />
      <View className="min-w-0 flex-1 basis-0 gap-1">
        <Text variant="subhead" weight="semibold" tone={look.text}>
          {title}
        </Text>
        {body !== undefined ? <Text variant="subhead">{body}</Text> : null}
        {action ? (
          <View className="pt-1">
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={action.label}
              onPress={action.onPress}
              hitSlop={HIT_SLOP}
              testID={action.testID}
              className="self-start"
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
      {dismissible ? (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={dismissAccessibilityLabel}
          onPress={onDismiss}
          hitSlop={HIT_SLOP}
          className="self-start"
        >
          {({ pressed }) => (
            <MotionSurface style={pressScaleStyle(pressed, reduceMotion)}>
              <Icon icon={CloseGlyph} size={20} color={colors.mutedForeground} />
            </MotionSurface>
          )}
        </Pressable>
      ) : null}
    </View>
  )
}
