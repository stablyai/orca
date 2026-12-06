import type { ReactNode } from 'react'
import { Animated, StyleSheet, type LayoutChangeEvent } from 'react-native'
import { useReduceMotion } from '../../platform/accessibility/use-reduced-motion'
import { cn, MotionSurface, Pressable, View } from '../primitives'
import { pressScaleStyle } from '../press'
import { Button } from './Button'
import { Text } from './Text'

// Paper Components › Bar (UINavigationBar via native stack, iOS bottom UIToolbar, M3 small app bar).

// An opacity that follows the scroll: useCollapsingTitle's barTitleOpacity / barDividerOpacity.
export type BarOpacity = Animated.Value | Animated.AnimatedInterpolation<number>

export type BarProps = {
  title?: string
  // IconButtons (back, ✕, a side panel) or a BarTextAction ("Cancel").
  leading?: ReactNode
  // At most two IconButtons (the ⋯ counts as one), or one BarTextAction (the confirm verb).
  trailing?: ReactNode
  // Symbol sides are 88 wide (two 44 buttons) inside a 4 inset; text sides are 80 inside a 16 inset.
  sides?: 'symbols' | 'text'
  // A page's bar sits on the background, a sheet's on the popover, a settings page's on the grouped background.
  surface?: 'screen' | 'sheet' | 'grouped'
  // Replaces the title with a control in the same centred slot (a title menu button).
  center?: ReactNode
  // A large-title page passes barTitleOpacity, so the inline title shows once the LargeTitle folds.
  titleOpacity?: BarOpacity
  // Shown only while content is scrolled under the bar: a flag, or barDividerOpacity to follow it.
  hairline?: boolean | BarOpacity
}

const SURFACE_CLASS = {
  screen: 'bg-background',
  sheet: 'bg-popover',
  grouped: 'bg-background-grouped'
} as const

const SIDE_CLASS = {
  symbols: 'w-22 flex-row items-center',
  text: 'w-20 flex-row items-center'
} as const

// One 44 row; both sides keep their width even when empty, so the title stays centred.
export function Bar({
  title,
  leading,
  trailing,
  sides = 'symbols',
  surface = 'screen',
  center,
  titleOpacity,
  hairline = false
}: BarProps) {
  return (
    <View className={SURFACE_CLASS[surface]}>
      <View className={cn('h-11 flex-row items-center', sides === 'text' ? 'px-4' : 'px-1')}>
        <View className={SIDE_CLASS[sides]}>{leading}</View>
        <View className="min-w-0 flex-1 basis-0 items-center">
          {center !== undefined ? (
            center
          ) : title !== undefined ? (
            <Animated.View
              style={[
                { alignSelf: 'stretch' },
                titleOpacity === undefined ? null : { opacity: titleOpacity }
              ]}
            >
              <Text
                variant="headline"
                numberOfLines={1}
                ellipsizeMode="tail"
                accessibilityRole="header"
                className="text-center"
              >
                {title}
              </Text>
            </Animated.View>
          ) : null}
        </View>
        <View className={cn(SIDE_CLASS[sides], 'justify-end')}>{trailing}</View>
      </View>
      <BarHairline shown={hairline} />
    </View>
  )
}

// Always takes its 0.5, so content never moves when it appears.
function BarHairline({ shown }: { shown: boolean | BarOpacity }) {
  const opacity = typeof shown === 'boolean' ? (shown ? 1 : 0) : shown
  return (
    <Animated.View style={{ opacity }} pointerEvents="none">
      <View className="bg-separator" style={{ height: StyleSheet.hairlineWidth }} />
    </Animated.View>
  )
}

export type LargeTitleProps = {
  title: string
  // useCollapsingTitle's onTitleLayout, so the fold knows the title's height.
  onLayout?: (event: LayoutChangeEvent) => void
}

// The 28/34 bold title of a top-level list, first thing in its scroll content under a Bar; it
// scrolls under the bar and the bar's inline title takes over.
export function LargeTitle({ title, onLayout }: LargeTitleProps) {
  return (
    <View className="px-4 pb-2" onLayout={onLayout}>
      <Text variant="display" numberOfLines={1} accessibilityRole="header">
        {title}
      </Text>
    </View>
  )
}

export type BarTextActionProps = {
  label: string
  onPress: () => void
  // Cancel leads in regular foreground; confirm trails as the brand semibold verb.
  kind: 'cancel' | 'confirm'
  // Dimmed, not hidden, until the form is valid.
  disabled?: boolean
  accessibilityLabel?: string
  testID?: string
}

export function BarTextAction({
  label,
  onPress,
  kind,
  disabled = false,
  accessibilityLabel,
  testID
}: BarTextActionProps) {
  const reduceMotion = useReduceMotion()
  const confirm = kind === 'confirm'
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel ?? label}
      accessibilityState={{ disabled }}
      disabled={disabled}
      onPress={onPress}
      testID={testID}
      className="h-11 flex-1 justify-center"
    >
      {({ pressed }) => (
        <MotionSurface style={pressScaleStyle(pressed, reduceMotion)}>
          <Text
            variant={confirm ? 'headline' : 'body'}
            tone={confirm ? (disabled ? 'faint' : 'brand') : 'foreground'}
            numberOfLines={1}
            className={confirm ? 'text-right' : 'text-left'}
          >
            {label}
          </Text>
        </MotionSurface>
      )}
    </Pressable>
  )
}

export type BottomToolbarProps = {
  // Up to a few IconButtons at the leading edge.
  leading?: ReactNode
  // The one prominent action, trailing in thumb reach.
  action?: { label: string; onPress: () => void; disabled?: boolean; testID?: string }
  // The safe-area bottom inset (useSafeAreaInsets().bottom); the toolbar row sits on it.
  bottomInset: number
}

// A detail page's bottom bar: icons leading, one prominent action trailing. Never shown with the
// tab bar on Android (M3).
export function BottomToolbar({ leading, action, bottomInset }: BottomToolbarProps) {
  return (
    <View className="bg-background" style={{ paddingBottom: bottomInset }}>
      <View className="bg-separator" style={{ height: StyleSheet.hairlineWidth }} />
      <View className="flex-row items-center pt-2 pr-4 pl-1">
        {leading}
        <View className="flex-1" />
        {action ? (
          <Button
            label={action.label}
            onPress={action.onPress}
            disabled={action.disabled}
            testID={action.testID}
          />
        ) : null}
      </View>
    </View>
  )
}
