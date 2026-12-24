import type { ReactNode } from 'react'
import {
  ScrollView,
  StyleSheet,
  Text,
  View,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
  type ScrollViewInstance
} from 'react-native'
import { Check, FolderGit2 } from 'lucide-react-native'
import { MobileBotAvatar } from '../../bots/MobileBotAvatar'
import { radii, spacing, type MobilePalette } from '../../theme/mobile-theme'
import {
  BACK_SWITCHER_LIST_VERTICAL_PADDING,
  BACK_SWITCHER_ROW_HEIGHT,
  BACK_SWITCHER_SECTION_HEADER_HEIGHT,
  type PopoverFrame
} from './back-switcher-geometry'
import type {
  BackSwitcherItem,
  BackSwitcherSection,
  BackSwitcherStatusTone
} from './back-switcher-sections'

export function BackSwitcherPopoverCard({
  popoverFrame,
  isDark,
  colors,
  scrollViewRef,
  onScroll,
  sections,
  highlightedId,
  emptyLabel
}: {
  popoverFrame: PopoverFrame
  isDark: boolean
  colors: MobilePalette
  scrollViewRef: { current: ScrollViewInstance | null }
  onScroll: (event: NativeSyntheticEvent<NativeScrollEvent>) => void
  sections: readonly BackSwitcherSection[]
  highlightedId: string | null
  emptyLabel: string
}) {
  const isEmpty = sections.length === 0
  return (
    <View
      style={[
        styles.popover,
        isDark ? styles.popoverShadowDark : styles.popoverShadowLight,
        {
          left: popoverFrame.left,
          top: popoverFrame.top,
          width: popoverFrame.width,
          height: popoverFrame.height,
          backgroundColor: colors.sheetSurface,
          borderColor: colors.floatingCardBorder
        }
      ]}
    >
      <ScrollView
        ref={scrollViewRef}
        scrollEnabled={false}
        showsVerticalScrollIndicator={true}
        onScroll={onScroll}
        scrollEventThrottle={16}
        contentContainerStyle={
          isEmpty
            ? styles.emptyScrollContent
            : { paddingVertical: BACK_SWITCHER_LIST_VERTICAL_PADDING }
        }
      >
        {isEmpty ? (
          <View style={styles.emptyState}>
            <Text style={[styles.emptyText, { color: colors.textMuted }]}>{emptyLabel}</Text>
          </View>
        ) : (
          sections.map((section) => (
            <View key={section.id}>
              <View style={styles.sectionHeader}>
                <Text
                  numberOfLines={1}
                  style={[styles.sectionHeaderText, { color: colors.textMuted }]}
                >
                  {section.title}
                </Text>
              </View>
              {section.items.map((item) => (
                <BackSwitcherRow
                  key={item.id}
                  item={item}
                  highlighted={item.id === highlightedId}
                  colors={colors}
                />
              ))}
            </View>
          ))
        )}
      </ScrollView>
    </View>
  )
}

function statusDotColor(
  tone: BackSwitcherStatusTone,
  highlighted: boolean,
  colors: MobilePalette
): string | null {
  if (highlighted) {
    return tone === 'idle' ? null : colors.onAccent
  }
  switch (tone) {
    case 'needs-you':
      return colors.agentQuestion
    case 'working':
      return colors.statusGreen
    case 'paused':
      return colors.textMuted
    case 'idle':
      return null
  }
}

function BackSwitcherRow({
  item,
  highlighted,
  colors
}: {
  item: BackSwitcherItem
  highlighted: boolean
  colors: MobilePalette
}): ReactNode {
  const dotColor = statusDotColor(item.statusTone, highlighted, colors)
  return (
    <View
      style={[styles.rowOuter, highlighted ? { backgroundColor: colors.accentBlue } : undefined]}
    >
      <View style={styles.leadingSlot}>
        {item.kind === 'bot' ? (
          <View style={styles.avatarWrap}>
            <MobileBotAvatar avatar={item.avatar} size={22} circular />
            {dotColor ? (
              <View
                style={[
                  styles.avatarStatusDot,
                  {
                    backgroundColor: dotColor,
                    borderColor: highlighted ? colors.accentBlue : colors.sheetSurface
                  }
                ]}
              />
            ) : null}
          </View>
        ) : (
          <View style={styles.threadIconWrap}>
            <FolderGit2
              size={16}
              color={highlighted ? colors.onAccent : colors.textSecondary}
              strokeWidth={2}
            />
            {dotColor ? (
              <View
                style={[
                  styles.threadStatusDot,
                  {
                    backgroundColor: dotColor,
                    borderColor: highlighted ? colors.accentBlue : colors.sheetSurface
                  }
                ]}
              />
            ) : null}
          </View>
        )}
      </View>
      <View style={styles.rowTextCol}>
        <Text
          numberOfLines={1}
          style={[
            styles.rowTitle,
            {
              color: highlighted
                ? colors.onAccent
                : item.statusTone === 'paused'
                  ? colors.textMuted
                  : colors.textPrimary
            },
            highlighted && styles.rowTitleHighlighted
          ]}
        >
          {item.title}
        </Text>
        {item.subtitle ? (
          <Text
            numberOfLines={1}
            style={[
              styles.rowSubtitle,
              { color: highlighted ? 'rgba(255, 255, 255, 0.84)' : colors.textSecondary }
            ]}
          >
            {item.subtitle}
          </Text>
        ) : null}
      </View>
      <View style={styles.trailingSlot}>
        {item.needsYouCount > 0 ? (
          <View
            style={[
              styles.countBadge,
              {
                backgroundColor: highlighted ? 'rgba(255, 255, 255, 0.24)' : colors.agentQuestion
              }
            ]}
          >
            <Text numberOfLines={1} style={[styles.countBadgeText, { color: colors.onAccent }]}>
              {item.needsYouCount > 99 ? '99+' : item.needsYouCount}
            </Text>
          </View>
        ) : null}
        {item.isCurrent ? (
          <Check
            size={14}
            color={highlighted ? colors.onAccent : colors.accentBlue}
            strokeWidth={2.5}
          />
        ) : null}
      </View>
    </View>
  )
}

const styles = StyleSheet.create({
  popover: {
    position: 'absolute',
    borderWidth: StyleSheet.hairlineWidth ?? 0.5,
    borderRadius: radii.surface,
    overflow: 'hidden'
  },
  popoverShadowDark: {
    shadowColor: '#000000',
    shadowOpacity: 0.45,
    shadowRadius: 18,
    shadowOffset: { width: 0, height: 8 },
    elevation: 12
  },
  popoverShadowLight: {
    shadowColor: '#000000',
    shadowOpacity: 0.16,
    shadowRadius: 16,
    shadowOffset: { width: 0, height: 6 },
    elevation: 10
  },
  sectionHeader: {
    height: BACK_SWITCHER_SECTION_HEADER_HEIGHT,
    paddingHorizontal: spacing.md,
    justifyContent: 'center'
  },
  sectionHeaderText: {
    fontSize: 11,
    lineHeight: 14,
    fontWeight: '600',
    letterSpacing: 0.4,
    textTransform: 'uppercase'
  },
  rowOuter: {
    height: BACK_SWITCHER_ROW_HEIGHT,
    marginHorizontal: spacing.xs + 2,
    paddingHorizontal: spacing.sm,
    borderRadius: radii.control,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm
  },
  leadingSlot: {
    width: 24,
    height: 24,
    alignItems: 'center',
    justifyContent: 'center'
  },
  avatarWrap: {
    position: 'relative',
    width: 22,
    height: 22
  },
  avatarStatusDot: {
    position: 'absolute',
    right: -2,
    bottom: -2,
    width: 8,
    height: 8,
    borderRadius: 4,
    borderWidth: 1.5
  },
  threadIconWrap: {
    position: 'relative',
    width: 22,
    height: 22,
    alignItems: 'center',
    justifyContent: 'center'
  },
  threadStatusDot: {
    position: 'absolute',
    right: 0,
    bottom: 0,
    width: 7,
    height: 7,
    borderRadius: 3.5,
    borderWidth: 1.5
  },
  rowTextCol: {
    flex: 1,
    minWidth: 0,
    justifyContent: 'center'
  },
  rowTitle: {
    fontSize: 14,
    lineHeight: 18,
    fontWeight: '500'
  },
  rowTitleHighlighted: {
    fontWeight: '600'
  },
  rowSubtitle: {
    fontSize: 11,
    lineHeight: 14
  },
  trailingSlot: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.xs
  },
  countBadge: {
    minWidth: 18,
    height: 18,
    paddingHorizontal: 5,
    borderRadius: radii.pill,
    alignItems: 'center',
    justifyContent: 'center'
  },
  countBadgeText: {
    fontSize: 11,
    lineHeight: 13,
    fontWeight: '600'
  },
  emptyScrollContent: {
    flexGrow: 1,
    justifyContent: 'center',
    alignItems: 'center',
    paddingHorizontal: spacing.md
  },
  emptyState: {
    paddingVertical: spacing.md,
    alignItems: 'center',
    justifyContent: 'center'
  },
  emptyText: {
    fontSize: 13,
    lineHeight: 18
  }
})
