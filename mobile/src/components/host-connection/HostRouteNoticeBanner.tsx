import type { ReactNode } from 'react'
import { Pressable, Text, View } from 'react-native'
import { X } from 'lucide-react-native'
import { glassSurface } from '../glass/glass-surface'
import { spacing, pressedStyle, type, radii } from '../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../theme/themed-styles'
import { useMobileColors } from '../../theme/use-mobile-color-scheme'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'

const TARGET = 44
const DISMISS_GLYPH = 16
const ACTION_HIT_SLOP = { left: 8, right: 8 }

// Monochrome notice reports vanished target; failure uses one red rule for action refusal without taking screen.
// Announce inserted banners: failure uses alert/assertive, notice uses polite live region (RN has no status role).
export function HostRouteNoticeBanner({
  message,
  tone = 'notice',
  action,
  onDismiss,
  leading,
  floats = false,
  cutName
}: {
  message: string
  /** A mark before the message, e.g. a status dot. */
  leading?: ReactNode
  tone?: 'notice' | 'failure'
  action?: { label: string; onPress: () => void }
  onDismiss?: () => void
  /** Drawn over a terminal or a chat, so it hides the text behind its own. */
  floats?: boolean
  /** Keeps the banner one line high, where this name in `message` gives way first. */
  cutName?: string
}) {
  const colors = useMobileColors()
  const styles = useThemedStyles(stylesSheet)
  const t = useMobileTranslation()
  const nameAt = cutName ? message.indexOf(cutName) : -1
  const nameEnd = nameAt + (cutName?.length ?? 0)
  // One line drops a plain space it starts with.
  const afterName = message.slice(nameEnd).replace(/^ /, '\u00A0')
  const beforeName = message.slice(0, nameAt)
  return (
    <View
      style={[styles.banner, floats && styles.floating]}
      accessibilityRole={tone === 'failure' ? 'alert' : undefined}
      accessibilityLiveRegion={tone === 'failure' ? 'assertive' : 'polite'}
    >
      <View style={[styles.body, cutName !== undefined && styles.oneLine]}>
        <View style={styles.content}>
          {leading}
          {nameAt === -1 ? (
            <Text style={[styles.text, tone === 'failure' && styles.failure]}>{message}</Text>
          ) : (
            <View style={styles.sentence} accessible accessibilityLabel={message}>
              {beforeName ? (
                <Text numberOfLines={1} style={styles.text}>
                  {beforeName}
                </Text>
              ) : null}
              <Text numberOfLines={1} style={styles.text}>
                {cutName}
              </Text>
              {afterName ? (
                <Text numberOfLines={1} style={[styles.text, styles.afterName]}>
                  {afterName}
                </Text>
              ) : null}
            </View>
          )}
        </View>
        {action ? (
          <Pressable
            style={({ pressed }) => [styles.actionTarget, pressed && pressedStyle]}
            hitSlop={ACTION_HIT_SLOP}
            onPress={action.onPress}
            accessibilityRole="button"
          >
            <Text style={styles.action}>{action.label}</Text>
          </Pressable>
        ) : null}
      </View>
      {onDismiss ? (
        <Pressable
          onPress={onDismiss}
          accessibilityRole="button"
          accessibilityLabel={t('components.hostRouteNoticeBanner.dismissNotice', 'Dismiss notice')}
          style={({ pressed }) => [styles.dismissTarget, pressed && pressedStyle]}
        >
          <X size={DISMISS_GLYPH} color={colors.textMuted} />
        </Pressable>
      ) : null}
    </View>
  )
}

const stylesSheet = themedStyleSheet((colors, scheme) => ({
  banner: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
    marginHorizontal: spacing.lg,
    marginVertical: spacing.xs,
    paddingVertical: spacing.md,
    paddingHorizontal: spacing.lg,
    borderRadius: radii.group,
    backgroundColor: colors.translucentFill
  },
  floating: glassSurface('control', scheme, { backgroundColor: colors.sheetGroup }),
  failure: { color: colors.statusRed },
  // Wraps the action onto a left-aligned second row on narrow widths or long locales instead of crushing the message.
  body: {
    flex: 1,
    minWidth: 0,
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    columnGap: spacing.md
  },
  oneLine: { flexWrap: 'nowrap' },
  sentence: { flexDirection: 'row', flex: 1, minWidth: 0 },
  // Large text leaves the name some room too.
  afterName: { flexShrink: 0, maxWidth: '75%' },
  content: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
    flexGrow: 1,
    flexShrink: 1,
    minWidth: 0,
    maxWidth: '100%'
  },
  text: { ...type.rowSubtitle, flexShrink: 1, color: colors.textPrimary },
  action: { ...type.button, fontSize: 15, color: colors.accentBlue },
  // 44 pt hit areas overhang the band's padding, keeping a single-row banner compact.
  actionTarget: {
    flexShrink: 0,
    minHeight: TARGET,
    marginVertical: -spacing.sm,
    justifyContent: 'center'
  },
  // The ✕ keeps its glyph on the band's right edge.
  dismissTarget: {
    flexShrink: 0,
    minWidth: TARGET,
    minHeight: TARGET,
    marginVertical: -spacing.sm,
    marginRight: -(TARGET - DISMISS_GLYPH) / 2,
    alignItems: 'center',
    justifyContent: 'center'
  }
}))
