import { StyleSheet } from 'react-native'
import { spacing, typography } from '../theme/mobile-theme'
import { themedStyleSheet, themedStyles } from '../theme/themed-styles'
import { diffStylesSheet } from './changes/mobile-source-control-diff-styles'
import { listStylesSheet } from './changes/mobile-source-control-list-styles'

const baseStylesSheet = themedStyleSheet((colors) => ({
  container: {
    flex: 1,
    backgroundColor: colors.bgBase
  },
  // NavBar draws the bar and its border; this fills the safe-area inset above it.
  header: {
    backgroundColor: colors.bgBase
  },
  statusLine: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    paddingTop: spacing.xs
  },
  // A 44 pt row target, as tall as the touch it takes.
  branchButton: {
    flexShrink: 1,
    minHeight: 44,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6
  },
  branchText: {
    flexShrink: 1,
    color: colors.textPrimary,
    fontSize: 15,
    fontWeight: '500'
  },
  conflictNote: {
    paddingBottom: spacing.sm,
    color: colors.textSecondary,
    fontSize: 13
  },
  commitsRow: {
    minHeight: 48,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: colors.borderSubtle
  },
  commitsRowPressed: {
    backgroundColor: colors.translucentFill
  },
  commitsRowText: {
    flex: 1,
    color: colors.textPrimary,
    fontSize: 15
  },
  workLiveRegion: {
    position: 'absolute',
    width: 1,
    height: 1,
    overflow: 'hidden',
    opacity: 0
  },
  syncText: {
    marginLeft: 'auto',
    color: colors.textSecondary,
    fontSize: typography.metaSize
  },
  // ↑ to push, ↓ to pull: icons and numbers on one line that never wraps under the branch.
  syncCounts: {
    marginLeft: 'auto',
    flexShrink: 0,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm
  },
  syncCount: { flexDirection: 'row', alignItems: 'center', gap: 2 },
  syncCountText: {
    color: colors.textSecondary,
    fontSize: typography.metaSize,
    fontVariant: ['tabular-nums']
  },
  // One quiet line for every state and error above the list: no boxes, no borders.
  feedbackLine: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    paddingTop: spacing.sm
  },
  feedbackText: {
    flexShrink: 1,
    paddingTop: spacing.sm,
    color: colors.textSecondary,
    fontSize: 13,
    lineHeight: 18
  },
  feedbackError: {
    color: colors.statusRed
  },
  // A plain line and about six of Git's; a long hook log scrolls here instead of pushing the files away.
  feedbackScroll: {
    maxHeight: 142,
    flexGrow: 0
  }
}))

export const stylesSheet = themedStyles((_colors, scheme) => ({
  ...baseStylesSheet.resolve(scheme),
  ...listStylesSheet.resolve(scheme),
  ...diffStylesSheet.resolve(scheme)
}))
