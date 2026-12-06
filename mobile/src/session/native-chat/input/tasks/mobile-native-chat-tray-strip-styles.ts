import { useContext } from 'react'
import { StyleSheet } from 'react-native'
import { radii, spacing, typography } from '../../../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../../../theme/themed-styles'
import { MobileNativeChatQueueAbovePromptContext } from '../../lower-region/mobile-native-chat-lower-region-context'

/** The collapsible box every live-work strip above the composer shares. */
export const trayStripStylesSheet = themedStyleSheet((colors) => ({
  // On the edges of the surface below: the composer's 12pt, or a prompt card's 8pt in its place.
  list: {
    marginHorizontal: spacing.md,
    marginVertical: spacing.xs
  },
  listAbovePrompt: {
    marginHorizontal: spacing.sm
  },
  box: {
    backgroundColor: colors.chatPanel,
    borderRadius: radii.surface,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.borderSubtle,
    overflow: 'hidden'
  },
  header: {
    minHeight: 36,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    paddingHorizontal: spacing.md
  },
  groupLabel: {
    color: colors.textMuted,
    fontSize: 10,
    fontFamily: typography.monoFamily,
    letterSpacing: 0.8,
    textTransform: 'uppercase',
    paddingBottom: spacing.xs / 2
  },
  caretOpen: {
    transform: [{ rotate: '180deg' }]
  },
  pressed: {
    backgroundColor: colors.translucentFill
  }
}))

/** A strip's outer style, on the same edges as the queue card and the composer or prompt card below. */
export function useTrayStripListStyle() {
  const strip = useThemedStyles(trayStripStylesSheet)
  const abovePrompt = useContext(MobileNativeChatQueueAbovePromptContext)
  return abovePrompt ? [strip.list, strip.listAbovePrompt] : strip.list
}
