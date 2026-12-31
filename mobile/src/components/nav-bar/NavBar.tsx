import { useCallback, useContext, useMemo, useRef, type ReactNode } from 'react'
import {
  Animated,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  View,
  type StyleProp,
  type ViewStyle
} from 'react-native'
import { ChevronDown } from 'lucide-react-native'
import { useReduceMotion } from '../../platform/accessibility/use-reduced-motion'
import { layout, pressedStyle, spacing, type } from '../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../theme/themed-styles'
import { useMobileColors } from '../../theme/use-mobile-color-scheme'
import { GLASS_ON } from '../glass/glass-surface'
import { useWorkingSweep } from '../motion/use-working-motion'
import { MiddleCutFileName } from '../text/MiddleCutFileName'
import type { ScrollableList } from '../list/list-place'
import {
  NavBarButtonGroup,
  NAV_BAR_BUTTON_SIZE,
  fitsOneButton,
  NavBarButtonOnSheetContext
} from './NavBarButton'
import { NavRailGround, NavRailSlot, useNavRail } from '../../layout/nav-rail'
import { ScrollEdge } from './ScrollEdge'

export const NAV_BAR_HEIGHT = 54
/** With a title and a subtitle, which outgrow NAV_BAR_HEIGHT at larger text sizes. */
export const navBarHeightAt = (textScale: number) =>
  Math.max(
    NAV_BAR_HEIGHT,
    (type.navTitle.lineHeight + type.navSubtitle.lineHeight) * textScale + 2 * spacing.xs
  )
const HAIRLINE_FADE_PX = 12
// Names the bar for a chat, which runs its transcript up under it.
const NAV_BAR = { dataSet: { navBar: '' } }
/** The glass buttons' own edge sits on the page margin. */
const BAR_INSET = layout.screenInset

export type NavBarScrollProps = {
  ref: (node: ScrollableList | null) => void
  onScroll: ReturnType<typeof Animated.event>
  scrollEventThrottle: number
}

/** The bar's hairline shows once something has scrolled under it. */
export function navBarDividerOpacity(scrollY: Animated.Value) {
  return scrollY.interpolate({
    inputRange: [0, HAIRLINE_FADE_PX],
    outputRange: [0, 1],
    extrapolate: 'clamp'
  })
}

/** Scroll-only bottom hairline state shared by a sticky header and its scrollable list. */
export function useNavBarScrollDivider() {
  const scrollY = useRef(new Animated.Value(0)).current
  const onScroll = useMemo(
    () =>
      Animated.event([{ nativeEvent: { contentOffset: { y: scrollY } } }], {
        useNativeDriver: Platform.OS !== 'web'
      }),
    [scrollY]
  )
  const dividerOpacity = useMemo(() => navBarDividerOpacity(scrollY), [scrollY])
  const list = useRef<ScrollableList>(null)
  const ref = useCallback(
    (node: ScrollableList | null) => {
      list.current = node
      if (!node) {
        scrollY.setValue(0)
      }
    },
    [scrollY]
  )
  return useMemo(
    () => ({
      dividerOpacity,
      list,
      scrollProps: {
        ref,
        onScroll,
        scrollEventThrottle: 16
      } satisfies NavBarScrollProps
    }),
    [dividerOpacity, onScroll, ref]
  )
}

type NavBarProps = {
  /** Usually the back button; a side-panel or close button where a screen has no back. */
  leading?: ReactNode
  title?: string
  /** The title is a file name: a long one is cut in the middle so its extension stays. */
  fileTitle?: boolean
  /** Before the title, as a chat's avatar is. */
  titleLeading?: ReactNode
  /** Makes the plain title a button, e.g. a host's name that opens its Fleet. */
  onTitlePress?: () => void
  titleAccessibilityHint?: string
  /** One short line under the title: host, workspace, or a status. */
  subtitle?: ReactNode
  /** Replaces the title block, e.g. the session title that opens its details card. */
  center?: ReactNode
  /** At most two NavBarButtons; anything more belongs in the ⋯ menu. */
  trailing?: ReactNode
  /** Keeps `trailing` in the bar where the side strip holds other keys, as over a terminal. */
  trailingInBar?: boolean
  /** The page's one main button, e.g. New: last of the trailing ones, and the last in the side strip. */
  create?: ReactNode
  /** A switcher or filter row under the title; it shares the bar's band, so the list slides under both. */
  accessory?: ReactNode
  style?: StyleProp<ViewStyle>
  /** On a grouped page (grey under white groups): the bar takes the page's grey, and its buttons a fill that reads on it. */
  grouped?: boolean
  /** Hides the static bottom hairline and fades one in from scroll via useNavBarScrollDivider. */
  dividerOpacity?: Animated.AnimatedInterpolation<number>
  /** From useRefreshHint: shown data is refreshing in the background. */
  refreshing?: boolean
}

// The one top bar: leading button, a centred compact title, and up to two trailing buttons.
export function NavBar({
  leading,
  title,
  fileTitle = false,
  titleLeading,
  onTitlePress,
  titleAccessibilityHint,
  subtitle,
  center,
  trailing: others,
  trailingInBar = false,
  create,
  accessory,
  style,
  grouped = false,
  dividerOpacity,
  refreshing = false
}: NavBarProps) {
  const styles = useThemedStyles(stylesSheet)
  const onSheet = useContext(NavBarButtonOnSheetContext)
  const colors = useMobileColors()
  const inRail = useNavRail()
  const trailing =
    create && !inRail ? (
      <>
        {others}
        {create}
      </>
    ) : (
      others
    )
  const ownGround = StyleSheet.flatten(style)?.backgroundColor
  const ground =
    typeof ownGround === 'string' && ownGround !== 'transparent'
      ? ownGround
      : grouped
        ? colors.groupedPage
        : colors.bgBase
  const narrow = fitsOneButton(leading) && fitsOneButton(trailing) && styles.sideNarrow
  return (
    <NavBarButtonOnSheetContext value={grouped || onSheet}>
      <View
        {...NAV_BAR}
        style={[
          styles.chrome,
          grouped && styles.chromeGrouped,
          (dividerOpacity || GLASS_ON) && styles.chromeWithoutDivider,
          style
        ]}
      >
        <View style={[styles.bar, inRail && styles.barBesideRail]}>
          {inRail ? (
            <>
              <NavRailGround color={ground} />
              <NavRailSlot slot="top">
                <NavBarButtonGroup rail>{leading}</NavBarButtonGroup>
              </NavRailSlot>
              {trailing && !trailingInBar ? (
                <NavRailSlot slot="actions">
                  <NavBarButtonGroup rail>{trailing}</NavBarButtonGroup>
                </NavRailSlot>
              ) : null}
              {create ? (
                <NavRailSlot slot="main">
                  <NavBarButtonGroup rail main>
                    {create}
                  </NavBarButtonGroup>
                </NavRailSlot>
              ) : null}
            </>
          ) : (
            <View style={[styles.side, narrow]}>
              <NavBarButtonGroup>{leading}</NavBarButtonGroup>
            </View>
          )}
          <View style={[styles.center, inRail && styles.centerBesideRail]}>
            {center ?? (
              <>
                {title !== undefined && titleLeading ? (
                  <View style={styles.titleRow}>
                    {titleLeading}
                    <Text
                      style={[styles.title, styles.titleButtonText]}
                      numberOfLines={1}
                      accessibilityRole="header"
                    >
                      {title}
                    </Text>
                  </View>
                ) : title !== undefined && fileTitle ? (
                  <NavBarFileTitle title={title} />
                ) : title !== undefined && onTitlePress ? (
                  <Pressable
                    style={({ pressed }) => pressed && pressedStyle}
                    onPress={onTitlePress}
                    accessibilityRole="button"
                    accessibilityLabel={title}
                    accessibilityHint={titleAccessibilityHint}
                  >
                    <Text style={styles.title} numberOfLines={1}>
                      {title}
                    </Text>
                  </Pressable>
                ) : title !== undefined ? (
                  <Text style={styles.title} numberOfLines={1} accessibilityRole="header">
                    {title}
                  </Text>
                ) : null}
                {subtitle !== undefined ? (
                  typeof subtitle === 'string' ? (
                    <Text style={styles.subtitle} numberOfLines={1}>
                      {subtitle}
                    </Text>
                  ) : (
                    <View style={styles.subtitleRow}>{subtitle}</View>
                  )
                ) : null}
              </>
            )}
          </View>
          {inRail && !trailingInBar ? null : (
            <View style={[inRail ? styles.sideBesideRail : [styles.side, narrow], styles.trailing]}>
              <NavBarButtonGroup>{trailing}</NavBarButtonGroup>
            </View>
          )}
        </View>
        {accessory !== undefined && accessory !== null ? (
          <View style={styles.accessory}>{accessory}</View>
        ) : null}
        <ScrollEdge ground={ground} />
        {dividerOpacity && !GLASS_ON ? (
          <Animated.View
            pointerEvents="none"
            style={[styles.divider, { opacity: dividerOpacity }]}
          />
        ) : null}
        {refreshing ? <NavBarRefreshLine /> : null}
      </View>
    </NavBarButtonOnSheetContext>
  )
}

// Sits on its parent's bottom edge so the title, subtitle and accessory never move.
export function NavBarRefreshLine() {
  const styles = useThemedStyles(stylesSheet)
  const reducedMotion = useReduceMotion()
  const sweep = useWorkingSweep(!reducedMotion)
  return (
    <View
      pointerEvents="none"
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      style={styles.refreshTrack}
    >
      <Animated.View
        ref={sweep.ref}
        onLayout={sweep.onLayout}
        style={[styles.refreshSegment, reducedMotion ? styles.refreshSegmentStill : sweep.style]}
      />
    </View>
  )
}

function NavBarFileTitle({ title }: { title: string }) {
  const styles = useThemedStyles(stylesSheet)
  return (
    <View style={styles.fileTitle} accessible accessibilityRole="header" accessibilityLabel={title}>
      <MiddleCutFileName name={title} style={styles.title} />
    </View>
  )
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
  const colors = useMobileColors()
  const styles = useThemedStyles(stylesSheet)
  const inRail = useNavRail()
  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel}
      style={({ pressed }) => [
        styles.titleButton,
        inRail && styles.atStart,
        pressed && pressedStyle
      ]}
    >
      <View style={styles.titleButtonRow}>
        {fileTitle ? (
          <View style={styles.titleButtonText}>
            <MiddleCutFileName name={title} style={styles.title} />
          </View>
        ) : (
          <Text style={[styles.title, styles.titleButtonText]} numberOfLines={1}>
            {title}
          </Text>
        )}
        <ChevronDown size={14} color={colors.textSecondary} strokeWidth={2.2} />
      </View>
      {subtitle !== undefined && subtitleLead ? (
        <View style={styles.subtitleSplit}>
          <Text style={styles.subtitle} numberOfLines={1}>
            {subtitleLead}
          </Text>
          <Text style={[styles.subtitle, styles.subtitleKept]} numberOfLines={1}>
            {/* The page drops a plain space at the start of a line. */}
            {`\u00a0· ${subtitle}`}
          </Text>
        </View>
      ) : subtitle !== undefined ? (
        <Text style={styles.subtitle} numberOfLines={1}>
          {subtitle}
        </Text>
      ) : null}
    </Pressable>
  )
}

/** Subtitle text for a custom subtitle row, e.g. beside a connection dot. */
export function NavBarSubtitleText({ children }: { children: ReactNode }) {
  const styles = useThemedStyles(stylesSheet)
  return (
    <Text style={styles.subtitle} numberOfLines={1}>
      {children}
    </Text>
  )
}

const stylesSheet = themedStyleSheet((colors) => ({
  chrome: {
    // Over the list beside it, for the scroll edge that hangs below.
    zIndex: 1,
    backgroundColor: colors.bgBase,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: colors.borderSubtle
  },
  bar: {
    minHeight: NAV_BAR_HEIGHT,
    paddingVertical: spacing.xs,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    paddingHorizontal: BAR_INSET
  },
  // Its buttons stand in the side strip, which leaves the bar one line of title.
  barBesideRail: { minHeight: 48 },
  centerBesideRail: { flex: 1, maxWidth: '100%', alignItems: 'flex-start' },
  atStart: { alignItems: 'flex-start' },
  accessory: {
    paddingBottom: spacing.sm
  },
  chromeGrouped: {
    backgroundColor: colors.groupedPage
  },
  chromeWithoutDivider: {
    borderBottomColor: 'transparent'
  },
  divider: {
    position: 'absolute',
    left: 0,
    right: 0,
    bottom: -StyleSheet.hairlineWidth,
    height: StyleSheet.hairlineWidth,
    backgroundColor: colors.borderSubtle
  },
  refreshTrack: {
    position: 'absolute',
    left: 0,
    right: 0,
    bottom: -StyleSheet.hairlineWidth,
    height: 2,
    overflow: 'hidden'
  },
  refreshSegment: {
    width: '28%',
    height: '100%',
    borderRadius: 1,
    backgroundColor: colors.textSecondary
  },
  refreshSegmentStill: {
    width: '100%',
    opacity: 0.45
  },
  // Equal sides keep the title centred whatever the buttons on either side; the floor fits two
  // buttons, so a long title truncates instead of covering them.
  side: {
    flex: 1,
    flexBasis: 0,
    minWidth: NAV_BAR_BUTTON_SIZE * 2 + spacing.md,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm
  },
  sideBesideRail: { flexDirection: 'row', alignItems: 'center' },
  sideNarrow: { minWidth: NAV_BAR_BUTTON_SIZE },
  trailing: {
    justifyContent: 'flex-end'
  },
  center: {
    flexShrink: 1,
    maxWidth: '62%',
    alignItems: 'center'
  },
  title: {
    ...type.navTitle,
    color: colors.textPrimary
  },
  titleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.xs,
    maxWidth: '100%'
  },
  subtitleSplit: {
    flexDirection: 'row',
    maxWidth: '100%'
  },
  subtitleKept: {
    flexShrink: 0
  },
  subtitleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    minWidth: 0
  },
  // A blank subtitle (a host name still loading) keeps its line, so the title never jumps when it arrives.
  subtitle: {
    ...type.navSubtitle,
    minHeight: type.navSubtitle.lineHeight,
    color: colors.textSecondary,
    flexShrink: 1
  },
  titleButton: {
    alignItems: 'center',
    minHeight: 44,
    justifyContent: 'center',
    maxWidth: '100%'
  },
  titleButtonRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.xs,
    maxWidth: '100%'
  },
  titleButtonText: {
    flexShrink: 1
  },
  fileTitle: {
    maxWidth: '100%'
  }
}))
