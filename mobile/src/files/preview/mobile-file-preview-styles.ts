import { Platform } from 'react-native'
import { layout, spacing, type, typography } from '../../theme/mobile-theme'
import { themedStyleSheet } from '../../theme/themed-styles'

export const filePreviewStylesSheet = themedStyleSheet((colors) => ({
  container: {
    flex: 1,
    backgroundColor: colors.bgBase
  },
  header: {
    backgroundColor: colors.bgBase
  },
  state: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    gap: spacing.md,
    padding: spacing.xl
  },
  stateText: {
    color: colors.textSecondary,
    fontSize: typography.bodySize,
    textAlign: 'center'
  },
  errorText: {
    color: colors.statusRed,
    fontSize: typography.bodySize,
    textAlign: 'center'
  },
  scroll: {
    flex: 1,
    minHeight: 0,
    backgroundColor: colors.bgBase
  },
  textContent: {
    padding: spacing.lg,
    paddingBottom: spacing.xl
  },
  // Rows run as wide as the longest line and scroll sideways together under the pinned gutter, as on the diff screen.
  codeListContent: {
    ...(Platform.OS === 'web' ? { overflowX: 'auto' as const } : {}),
    paddingTop: spacing.sm
  },
  truncatedBar: {
    paddingHorizontal: layout.screenInset,
    paddingTop: spacing.sm,
    color: colors.textSecondary,
    ...type.footnote
  },
  textPreview: {
    color: colors.textPrimary,
    fontFamily: typography.monoFamily,
    fontSize: 13,
    lineHeight: 19
  },
  markdownContent: {
    padding: spacing.lg,
    paddingBottom: spacing.xl
  },
  // One Preview / Source switch for every previewable type, full width on the page's edge.
  modeBar: {
    paddingHorizontal: layout.screenInset,
    paddingTop: spacing.xs
  },
  modeSwitch: {
    backgroundColor: colors.bgPanel
  },
  truncatedNote: {
    marginBottom: spacing.md,
    color: colors.textSecondary,
    fontSize: typography.metaSize
  },
  imageContainer: {
    flex: 1,
    backgroundColor: colors.bgBase
  },
  videoStage: {
    flex: 1,
    backgroundColor: colors.bgBase,
    alignItems: 'center',
    justifyContent: 'center'
  },
  audioStage: {
    flex: 1,
    backgroundColor: colors.bgBase,
    alignItems: 'center',
    justifyContent: 'center',
    gap: spacing.lg,
    paddingHorizontal: spacing.xl
  },
  audioTitle: {
    color: colors.textPrimary,
    fontSize: typography.bodySize,
    fontWeight: '500',
    textAlign: 'center'
  },
  progressTrack: {
    width: 180,
    height: 3,
    borderRadius: 2,
    backgroundColor: colors.borderSubtle,
    overflow: 'hidden'
  },
  progressFill: {
    height: '100%',
    borderRadius: 2,
    backgroundColor: colors.accentBlue
  },
  editContainer: {
    flex: 1,
    backgroundColor: colors.bgBase,
    padding: spacing.lg
  },
  saveErrorText: {
    marginBottom: spacing.sm,
    color: colors.statusRed,
    fontSize: typography.metaSize
  },
  previewSaveErrorText: {
    paddingHorizontal: spacing.lg,
    paddingVertical: spacing.sm,
    color: colors.statusRed,
    fontSize: typography.metaSize
  },
  editInput: {
    flex: 1,
    color: colors.textPrimary,
    fontFamily: typography.monoFamily,
    // iOS zooms the page when a field under 16px takes focus; a literal, not the seam, avoids an extra shared chunk.
    fontSize: 16,
    lineHeight: 22,
    padding: 0
  }
}))

export const chatAttachmentPreviewStylesSheet = themedStyleSheet((colors, scheme) => ({
  ...filePreviewStylesSheet.resolve(scheme),
  binaryBody: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    gap: spacing.md,
    paddingHorizontal: spacing.xl
  },
  topBar: {
    minHeight: 58,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
    paddingHorizontal: spacing.md
  },
  backButton: {
    width: 36,
    height: 36,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: 6,
    borderCurve: 'circular'
  },
  meta: {
    marginTop: 2,
    color: colors.textSecondary,
    fontSize: typography.metaSize
  },
  saveButtonDisabled: {
    opacity: 0.42
  },
  scroll: {
    flex: 1,
    backgroundColor: colors.editorSurface
  },
  textContent: {
    padding: spacing.md,
    paddingBottom: spacing.xl
  }
}))
