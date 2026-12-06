import { useContext, type ReactNode } from 'react'
import { Animated, StyleSheet, type StyleProp, type ViewStyle } from 'react-native'
import { ChevronDown } from 'lucide-react-native'
import {
  useReduceMotion,
  useReducedMotionEnabled
} from '../../platform/accessibility/use-reduced-motion'
import { Text } from '../../ui/components/Text'
import { Icon } from '../../ui/icon'
import { cn, MotionSurface, Pressable, View } from '../../ui/primitives'
import { pressScaleStyle } from '../../ui/press'
import { fontWeights, textStyles } from '../../ui/theme/tokens'
import { useUiColors } from '../../ui/theme/use-ui-colors'
import { useWorkingSweep } from '../motion/use-working-motion'
import { MiddleCutFileName } from '../text/MiddleCutFileName'
import { NavBarButtonOnSheetContext } from './NavBarButton'

// Paper Bar's row.
export const NAV_BAR_HEIGHT = 44

type NavBarProps = {
  /** Usually the back button; a side-panel or close button where a screen has no back. */
  leading?: ReactNode
  title?: string
  /** The title is a file name: a long one is cut in the middle so its extension stays. */
  fileTitle?: boolean
  /** Before the title, as a chat's avatar is. */
  titleLeading?: ReactNode
  /** One short line under the title: host, workspace, or a status. */
  subtitle?: ReactNode
  /** Replaces the title block, e.g. the session title that opens its details card. */
  center?: ReactNode
  /** At most two NavBarButtons; anything more belongs in the ⋯ menu. */
  trailing?: ReactNode
  /** A switcher or filter row under the title; it shares the bar's band, so the list slides under both. */
  accessory?: ReactNode
  style?: StyleProp<ViewStyle>
  /** On a grouped page (grey under white groups): the bar takes the page's grey. */
  grouped?: boolean
  /** From useCollapsingTitle: the title waits until the list's PageTitle has scrolled under the bar. */
  titleOpacity?: Animated.AnimatedInterpolation<number>
  dividerOpacity?: Animated.AnimatedInterpolation<number>
  /** From useRefreshHint: shown data is refreshing in the background. */
  refreshing?: boolean
}

// Paper Bar: a 44 row with a leading side, a centred 17/22 semibold title, and up to two trailing
// buttons. Sides are equal and at least 88 (two 44 buttons); they grow for wider content, such as a
// text button, so the title stays centred.
export function NavBar({
  leading,
  title,
  fileTitle = false,
  titleLeading,
  subtitle,
  center,
  trailing,
  accessory,
  style,
  grouped = false,
  titleOpacity,
  dividerOpacity,
  refreshing = false
}: NavBarProps) {
  const onSheet = useContext(NavBarButtonOnSheetContext)
  return (
    <NavBarButtonOnSheetContext value={grouped || onSheet}>
      <View
        className={cn(
          grouped ? 'bg-background-grouped' : 'bg-background',
          dividerOpacity ? 'border-transparent' : 'border-separator'
        )}
        style={[{ borderBottomWidth: StyleSheet.hairlineWidth }, style]}
      >
        <View className="h-11 flex-row items-center px-1">
          <View className="min-w-22 flex-1 basis-0 flex-row items-center">{leading}</View>
          <Animated.View
            style={[styles.center, titleOpacity ? { opacity: titleOpacity } : undefined]}
          >
            {center ?? (
              <>
                {title !== undefined && titleLeading ? (
                  <View className="max-w-full flex-row items-center gap-1">
                    {titleLeading}
                    <Text
                      variant="headline"
                      numberOfLines={1}
                      accessibilityRole="header"
                      className="shrink"
                    >
                      {title}
                    </Text>
                  </View>
                ) : title !== undefined && fileTitle ? (
                  <NavBarFileTitle title={title} />
                ) : title !== undefined ? (
                  <Text
                    variant="headline"
                    numberOfLines={1}
                    ellipsizeMode="tail"
                    accessibilityRole="header"
                    className="text-center"
                  >
                    {title}
                  </Text>
                ) : null}
                {subtitle !== undefined ? (
                  typeof subtitle === 'string' ? (
                    <NavBarSubtitleText>{subtitle}</NavBarSubtitleText>
                  ) : (
                    <View className="min-w-0 flex-row items-center gap-1">{subtitle}</View>
                  )
                ) : null}
              </>
            )}
          </Animated.View>
          <View className="min-w-22 flex-1 basis-0 flex-row items-center justify-end">
            {trailing}
          </View>
        </View>
        {accessory !== undefined && accessory !== null ? (
          <View className="pb-2">{accessory}</View>
        ) : null}
        {dividerOpacity ? (
          <Animated.View pointerEvents="none" style={[styles.divider, { opacity: dividerOpacity }]}>
            <View className="h-full bg-separator" />
          </Animated.View>
        ) : null}
        {refreshing ? <NavBarRefreshLine /> : null}
      </View>
    </NavBarButtonOnSheetContext>
  )
}

// Paper's progress look (brand fill on a fill track), sweeping because the wait has no known end.
// Sits on its parent's bottom edge so the title, subtitle and accessory never move.
export function NavBarRefreshLine() {
  const reducedMotion = useReducedMotionEnabled()
  const sweep = useWorkingSweep(reducedMotion === false)
  // Draw nothing until the preference is known, so a reveal never swaps shapes.
  if (reducedMotion === null) {
    return null
  }
  return (
    <View
      pointerEvents="none"
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      className="absolute right-0 left-0 h-1 overflow-hidden bg-fill"
      style={{ bottom: -StyleSheet.hairlineWidth }}
    >
      <Animated.View
        ref={sweep.ref}
        onLayout={sweep.onLayout}
        style={reducedMotion ? styles.refreshSegmentStill : [styles.refreshSegment, sweep.style]}
      >
        <View className="h-full rounded-full bg-brand" />
      </Animated.View>
    </View>
  )
}

function NavBarFileTitle({ title }: { title: string }) {
  const titleStyle = useHeadlineStyle()
  return (
    <View className="max-w-full" accessible accessibilityRole="header" accessibilityLabel={title}>
      <MiddleCutFileName name={title} style={titleStyle} />
    </View>
  )
}

// MiddleCutFileName takes a style, not a className: the headline text style as an object.
function useHeadlineStyle() {
  const colors = useUiColors()
  return { ...textStyles.body, fontWeight: fontWeights.semibold.native, color: colors.foreground }
}

/** A title that opens a picker, e.g. the diff screen's file name that opens Jump to file. */
export function NavBarTitleButton({
  title,
  fileTitle = false,
  subtitle,
  subtitleLead,
  onPress,
  accessibilityLabel
}: {
  title: string
  /** The title is a file name, cut in the middle so its extension stays. */
  fileTitle?: boolean
  subtitle?: string
  /** Before the subtitle and cut first when the line runs long, e.g. a folder before "Unstaged · 3 of 12". */
  subtitleLead?: string
  onPress: () => void
  accessibilityLabel: string
}) {
  const colors = useUiColors()
  const reduceMotion = useReduceMotion()
  const titleStyle = useHeadlineStyle()
  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel}
      className="min-h-11 max-w-full justify-center"
    >
      {({ pressed }) => (
        <MotionSurface
          className="max-w-full items-center"
          style={pressScaleStyle(pressed, reduceMotion)}
        >
          <View className="max-w-full flex-row items-center gap-1">
            {fileTitle ? (
              <View className="shrink">
                <MiddleCutFileName name={title} style={titleStyle} />
              </View>
            ) : (
              <Text variant="headline" numberOfLines={1} className="shrink">
                {title}
              </Text>
            )}
            <Icon icon={ChevronDown} size={16} color={colors.mutedForeground} />
          </View>
          {subtitle !== undefined && subtitleLead ? (
            <View className="max-w-full flex-row">
              <NavBarSubtitleText>{subtitleLead}</NavBarSubtitleText>
              <Text variant="caption" tone="muted" numberOfLines={1} className="shrink-0">
                {` · ${subtitle}`}
              </Text>
            </View>
          ) : subtitle !== undefined ? (
            <NavBarSubtitleText>{subtitle}</NavBarSubtitleText>
          ) : null}
        </MotionSurface>
      )}
    </Pressable>
  )
}

/** Subtitle text for a custom subtitle row, e.g. beside a connection dot. */
export function NavBarSubtitleText({ children }: { children: ReactNode }) {
  // A blank subtitle (a host name still loading) keeps its line, so the title never jumps when it arrives.
  return (
    <Text variant="caption" tone="muted" numberOfLines={1} className="min-h-4 shrink">
      {children}
    </Text>
  )
}

// Animated views take no className: these are the layout the animations drive.
const styles = StyleSheet.create({
  center: {
    flexShrink: 1,
    maxWidth: '62%',
    alignItems: 'center'
  },
  divider: {
    position: 'absolute',
    left: 0,
    right: 0,
    bottom: -StyleSheet.hairlineWidth,
    height: StyleSheet.hairlineWidth
  },
  refreshSegment: {
    width: '28%',
    height: '100%'
  },
  refreshSegmentStill: {
    width: '100%',
    height: '100%',
    opacity: 0.5
  }
})
