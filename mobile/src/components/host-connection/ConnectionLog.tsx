import { useRef, useState } from 'react'
import {
  ScrollView,
  StyleSheet,
  Text,
  View,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
  type ScrollViewInstance
} from 'react-native'
import type { ConnectionLogEntry } from '../../diagnostics/connection/connection-log-types'
import { radii, spacing, typography, type MobilePalette } from '../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../theme/themed-styles'
import { useMobileColors } from '../../theme/use-mobile-color-scheme'

type Props = {
  entries: ConnectionLogEntry[]
  // Label log scope before first entry (Pairing vs Reconnect).
  title?: string
  fillAvailableHeight?: boolean
}

const levelColor = (colors: MobilePalette): Record<ConnectionLogEntry['level'], string> => ({
  info: colors.textSecondary,
  success: colors.statusGreen,
  warn: colors.statusAmber,
  error: colors.statusRed
})

const LEVEL_GLYPH: Record<ConnectionLogEntry['level'], string> = {
  info: '•',
  success: '✓',
  warn: '!',
  error: '✕'
}

/** A reader this close to the last line still follows new ones. */
const FOLLOW_WITHIN = 40
/** Holds the line being read in place when the oldest ones are dropped. */
const HOLD_READING_PLACE = { minIndexForVisible: 0 } as const

function formatTime(ts: number, baseTs: number): string {
  // Elapsed seconds expose connection stalls better than wall-clock time.
  const elapsed = Math.max(0, ts - baseTs) / 1000
  if (elapsed < 10) {
    return `+${elapsed.toFixed(2)}s`
  }
  if (elapsed < 100) {
    return `+${elapsed.toFixed(1)}s`
  }
  return `+${Math.round(elapsed)}s`
}

export function ConnectionLog({ entries, title, fillAvailableHeight = false }: Props) {
  const styles = useThemedStyles(stylesSheet)
  const colors = useMobileColors()
  const scrollRef = useRef<ScrollViewInstance | null>(null)
  const [following, setFollowing] = useState(true)
  const followFromEnd = ({ nativeEvent }: NativeSyntheticEvent<NativeScrollEvent>) => {
    const { contentOffset, contentSize, layoutMeasurement } = nativeEvent
    setFollowing(contentSize.height - contentOffset.y - layoutMeasurement.height <= FOLLOW_WITHIN)
  }

  if (entries.length === 0) {
    return null
  }
  const baseTs = entries[0]!.ts
  const keyOccurrences = new Map<string, number>()
  const levelColors = levelColor(colors)

  return (
    <View
      style={[
        styles.container,
        fillAvailableHeight ? styles.fillContainer : styles.boundedContainer
      ]}
    >
      {title && <Text style={styles.title}>{title}</Text>}
      <ScrollView
        ref={scrollRef}
        style={fillAvailableHeight ? styles.fillScroll : styles.boundedScroll}
        contentContainerStyle={styles.scrollContent}
        showsVerticalScrollIndicator={false}
        // Not while following: a full log swaps its oldest line for a new one without changing height.
        maintainVisibleContentPosition={following ? undefined : HOLD_READING_PLACE}
        onScrollBeginDrag={() => setFollowing(false)}
        onScrollEndDrag={followFromEnd}
        onMomentumScrollEnd={followFromEnd}
        onScrollToTop={followFromEnd}
        onContentSizeChange={() => {
          if (following) {
            scrollRef.current?.scrollToEnd({ animated: false })
          }
        }}
      >
        {entries.map((entry) => {
          const occurrence = keyOccurrences.get(entry.id) ?? 0
          keyOccurrences.set(entry.id, occurrence + 1)
          const renderKey = occurrence === 0 ? entry.id : `${entry.id}:${occurrence}`
          return (
            <View key={renderKey} style={styles.row}>
              <Text style={styles.timestamp}>{formatTime(entry.ts, baseTs)}</Text>
              <Text style={[styles.glyph, { color: levelColors[entry.level] }]}>
                {LEVEL_GLYPH[entry.level]}
              </Text>
              <View style={styles.rowText}>
                <Text style={[styles.message, { color: levelColors[entry.level] }]}>
                  {entry.message}
                  {entry.repeatCount ? ` ×${entry.repeatCount}` : ''}
                </Text>
                {entry.detail && (
                  <Text style={styles.detail} numberOfLines={2}>
                    {entry.detail}
                  </Text>
                )}
              </View>
            </View>
          )
        })}
      </ScrollView>
    </View>
  )
}

const stylesSheet = themedStyleSheet((colors) => ({
  container: {
    width: '100%',
    backgroundColor: colors.bgPanel,
    borderRadius: radii.surface,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.borderSubtle,
    paddingVertical: spacing.sm,
    paddingHorizontal: spacing.md
  },
  boundedContainer: {
    maxHeight: 240
  },
  fillContainer: {
    flex: 1
  },
  title: {
    fontSize: typography.metaSize,
    fontFamily: typography.monoFamily,
    color: colors.textMuted,
    textTransform: 'uppercase',
    letterSpacing: 1,
    marginBottom: spacing.xs
  },
  boundedScroll: {
    maxHeight: 200
  },
  fillScroll: {
    flex: 1
  },
  scrollContent: {
    gap: 6
  },
  row: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: spacing.sm
  },
  timestamp: {
    fontFamily: typography.monoFamily,
    fontSize: typography.metaSize,
    color: colors.textMuted,
    width: 52,
    paddingTop: 1
  },
  glyph: {
    fontFamily: typography.monoFamily,
    fontSize: typography.metaSize,
    width: 12,
    textAlign: 'center',
    paddingTop: 1
  },
  rowText: {
    flex: 1
  },
  message: {
    fontFamily: typography.monoFamily,
    fontSize: typography.metaSize,
    lineHeight: 16
  },
  detail: {
    fontFamily: typography.monoFamily,
    fontSize: 11,
    color: colors.textMuted,
    lineHeight: 14,
    marginTop: 1
  }
}))
