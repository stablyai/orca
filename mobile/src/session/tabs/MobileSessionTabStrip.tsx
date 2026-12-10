import { useEffect, useLayoutEffect, useRef } from 'react'
import { Pressable, ScrollView, Text, View, type ScrollViewInstance } from 'react-native'
import { useReduceMotion } from '../../platform/accessibility/use-reduced-motion'
import { triggerSelection } from '../../platform/haptics/haptics'
import { radii, spacing, type } from '../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../theme/themed-styles'
import { MobileSessionTabMark } from './MobileSessionTabMark'
import type { MobileSessionTabSummary } from './mobile-session-tab-rows'
import type { SessionTabStripSize } from './session-tab-strip-settings'

/** Every tab takes at least this much height to touch, whatever it draws. */
const MIN_HIT = 44
// Visual pill heights per size, with type roles and mark sizes from the theme's scale.
const SIZES = {
  compact: { height: 28, text: type.meta, mark: 14 },
  regular: { height: 34, text: type.footnote, mark: 16 },
  large: { height: 40, text: type.rowTitle, mark: 18 }
} as const satisfies Record<SessionTabStripSize, unknown>
// A long title truncates rather than pushing every other tab off the strip.
const MAX_TAB_WIDTH = 200
const TAB_GAP = spacing.xs

/**
 * The session's tabs across the top bar, for a phone held sideways or a tablet: one tap switches,
 * and the current tab scrolls into view whenever it changes.
 */
export function MobileSessionTabStrip({
  tabs,
  activeTabId,
  size,
  onPick
}: {
  tabs: readonly MobileSessionTabSummary[]
  activeTabId: string | null
  size: SessionTabStripSize
  onPick: (tab: MobileSessionTabSummary['tab']) => void
}) {
  const styles = useThemedStyles(stylesSheet)
  const reduceMotion = useReduceMotion()
  const metrics = SIZES[size]
  const scrollRef = useRef<ScrollViewInstance>(null)
  const viewportWidth = useRef(0)
  // Widths, not x: web reports only size changes, so a shifted tab's x goes stale.
  const widths = useRef(new Map<string, number>())
  const revealActive = (animated: boolean) => {
    if (!activeTabId || viewportWidth.current === 0) {
      return
    }
    let start = 0
    for (const row of tabs) {
      const width = widths.current.get(row.tab.id)
      if (width === undefined) {
        return
      }
      if (row.tab.id === activeTabId) {
        // Centred where the strip allows, so the tabs either side of it show too.
        const x = Math.max(0, start - (viewportWidth.current - width) / 2)
        scrollRef.current?.scrollTo({ x, animated })
        return
      }
      start += width + TAB_GAP
    }
  }
  const revealRef = useRef(revealActive)
  useLayoutEffect(() => {
    revealRef.current = revealActive
  })
  useEffect(() => {
    revealRef.current(!reduceMotion)
  }, [activeTabId, reduceMotion])
  // Not on every render, so a re-render never undoes the user's own scroll; a closed or reordered tab moves it.
  const order = tabs.map((row) => row.tab.id).join('\n')
  useEffect(() => {
    revealRef.current(false)
  }, [order])
  return (
    <ScrollView
      ref={scrollRef}
      horizontal
      showsHorizontalScrollIndicator={false}
      style={styles.strip}
      contentContainerStyle={styles.content}
      onLayout={(event) => {
        viewportWidth.current = event.nativeEvent.layout.width
        revealRef.current(false)
      }}
      accessibilityRole="tablist"
    >
      {tabs.map((row) => {
        const active = row.tab.id === activeTabId
        return (
          <Pressable
            key={row.tab.id}
            // The padding, not the pill, is the target, so a compact tab still takes a full touch.
            style={[styles.hit, { minHeight: Math.max(MIN_HIT, metrics.height) }]}
            onLayout={(event) => {
              const width = event.nativeEvent.layout.width
              if (widths.current.get(row.tab.id) !== width) {
                widths.current.set(row.tab.id, width)
                revealRef.current(false)
              }
            }}
            onPress={() => {
              if (!active) {
                triggerSelection()
                onPick(row.tab)
              }
            }}
            accessibilityRole="tab"
            accessibilityState={{ selected: active }}
            // The page drops accessibilityState.selected without emitting aria-selected; set both.
            aria-selected={active}
            accessibilityLabel={row.title}
          >
            {({ pressed }) => (
              <View
                style={[
                  styles.pill,
                  { height: metrics.height },
                  active && styles.pillActive,
                  pressed && !active && styles.pillPressed
                ]}
              >
                <MobileSessionTabMark row={row} size={metrics.mark} />
                <Text
                  style={[metrics.text, styles.title, active && styles.titleActive]}
                  numberOfLines={1}
                >
                  {row.title}
                </Text>
              </View>
            )}
          </Pressable>
        )
      })}
    </ScrollView>
  )
}

const stylesSheet = themedStyleSheet((colors) => ({
  strip: { flex: 1 },
  content: { alignItems: 'center', gap: TAB_GAP },
  hit: { justifyContent: 'center', maxWidth: MAX_TAB_WIDTH },
  pill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.xsm,
    paddingHorizontal: spacing.sm,
    borderRadius: radii.control
  },
  pillActive: { backgroundColor: colors.bgRaised },
  pillPressed: { backgroundColor: colors.translucentFill },
  title: { flexShrink: 1, color: colors.textSecondary },
  titleActive: { color: colors.textPrimary }
}))
