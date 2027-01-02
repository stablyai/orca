import { StyleSheet } from 'react-native'
import { radii, spacing, type } from '../../../theme/mobile-theme'
import { themedStyleSheet } from '../../../theme/themed-styles'

export const prTabStylesSheet = themedStyleSheet((colors) => ({
  container: { flex: 1, backgroundColor: colors.bgBase },
  // The hub's PR tab is a grouped page; the diff-review dock beside a diff stays on the screen's own ground.
  containerGrouped: { backgroundColor: colors.groupedPage },
  dockBar: { flexDirection: 'row', justifyContent: 'flex-end', paddingHorizontal: spacing.sm },
  scroll: { flex: 1 },
  content: { paddingHorizontal: spacing.lg, paddingTop: spacing.md, gap: spacing.md },
  contentFill: { flexGrow: 1 },
  stateArea: { flex: 1, padding: spacing.lg, justifyContent: 'center' },
  blockedText: { ...type.body, color: colors.textSecondary, textAlign: 'center' },
  header: { gap: spacing.xs },
  metaRow: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm, flexWrap: 'wrap' },
  badge: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.xs,
    paddingHorizontal: spacing.sm,
    paddingVertical: 1,
    borderRadius: radii.pill,
    borderWidth: StyleSheet.hairlineWidth
  },
  badgeText: { ...type.meta, fontWeight: '600' },
  number: { ...type.footnote, fontWeight: '600', color: colors.textPrimary },
  meta: { ...type.meta, color: colors.textSecondary, flexShrink: 1 },
  title: { ...type.detailTitle, color: colors.textPrimary },
  refs: { ...type.rowSubtitle, color: colors.textSecondary },
  refsLoading: { height: type.rowSubtitle.lineHeight },
  changesValue: { ...type.rowValue, fontVariant: ['tabular-nums'] },
  additions: { color: colors.gitDecorationAdded },
  deletions: { color: colors.gitDecorationDeleted },
  descriptionHeader: {
    // Over the text under it, which Edit's tap area reaches into.
    zIndex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingTop: spacing.xs
  },
  sectionLabel: { ...type.sectionHeader, color: colors.textSecondary },
  textAction: { ...type.buttonCompact, color: colors.textPrimary },
  // 44 pt to tap, without moving its word or the text under it.
  descriptionEdit: {
    minWidth: 44,
    height: 44,
    marginVertical: (type.buttonCompact.lineHeight - 44) / 2,
    alignItems: 'flex-end',
    justifyContent: 'center'
  },
  descriptionMuted: { ...type.body, color: colors.textMuted },
  showMore: { ...type.button, color: colors.textPrimary, paddingTop: spacing.xs },
  errorText: { ...type.footnote, color: colors.statusRed },
  footer: {
    paddingHorizontal: spacing.lg,
    paddingTop: spacing.sm,
    gap: spacing.sm,
    backgroundColor: colors.bgBase
  },
  reason: { ...type.footnote, color: colors.textSecondary, textAlign: 'center' },
  reasonStrong: { color: colors.textPrimary, fontWeight: '600' },
  actionRow: { flexDirection: 'row', gap: spacing.sm },
  // The dock's quiet choices (Merge when ready, Ready for review), as the next-step bar draws them.
  actionSecondary: {
    height: 48,
    borderRadius: radii.control,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: spacing.sm,
    paddingHorizontal: spacing.lg,
    backgroundColor: colors.bgRaised
  },
  actionGrow: { flex: 1 },
  actionLabel: { ...type.button, color: colors.textPrimary },
  mergedNote: {
    minHeight: 48,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: spacing.sm
  }
}))

export const prSheetStylesSheet = themedStyleSheet((colors) => ({
  // Groups span the sheet like every other sheet's; text lines up with the rows' 16 pt inset.
  body: { paddingBottom: spacing.lg, gap: spacing.md },
  note: { ...type.footnote, color: colors.textSecondary, paddingHorizontal: spacing.lg },
  noteHidden: { opacity: 0 },
  error: { ...type.footnote, color: colors.statusRed, paddingHorizontal: spacing.lg },
  state: { ...type.meta, color: colors.textSecondary },
  approved: { color: colors.statusGreen },
  field: {
    ...type.field,
    paddingHorizontal: spacing.lg,
    paddingVertical: spacing.md
  },
  multiline: { minHeight: 160, maxHeight: 320, textAlignVertical: 'top' }
}))
