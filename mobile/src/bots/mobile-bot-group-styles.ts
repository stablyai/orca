import { radii, spacing, typography } from '../theme/mobile-theme'
import { themedStyleSheet } from '../theme/themed-styles'
export const groupStylesSheet = themedStyleSheet((colors) => ({
  screen: { flex: 1, backgroundColor: colors.bgBase },
  // The drawer's 16 pt side inset is the sheet's: the field and groups sit on it.
  nameField: { paddingVertical: spacing.md },
  picture: { alignItems: 'center', paddingTop: spacing.md },
  emptyPictureOver: { position: 'absolute', top: spacing.md },
  checkSpace: { width: 17 },
  remote: { marginTop: spacing.lg },
  // The 96pt picture's slot with desktop's empty face: a 20/28 dashed circle in the middle.
  emptyPicture: {
    width: 68,
    height: 68,
    margin: 14,
    borderRadius: radii.pill,
    borderWidth: 1,
    borderStyle: 'dashed',
    borderColor: colors.inputBorder,
    alignItems: 'center',
    justifyContent: 'center'
  },
  suggestion: { paddingTop: spacing.sm },
  notice: { color: colors.textSecondary, fontSize: typography.metaSize, padding: spacing.md },
  // The waiting card's 16 pt side inset; a long name gives way to its status.
  // As the chat caps its card: the conversation stays in view and a tall card scrolls inside.
  dock: { flexShrink: 1, minHeight: 0, maxHeight: '60%' },
  dockAnswering: { maxHeight: '100%' },
  dockCard: { flexShrink: 1, minHeight: 0 },
  waitingLine: {
    flexDirection: 'row',
    paddingHorizontal: spacing.lg,
    paddingVertical: spacing.md
  },
  waitingName: { flexShrink: 1, minWidth: 0 },
  waitingStatus: { flexShrink: 0, maxWidth: '100%' },
  // Chat rows draw no space around themselves, so a turn spaces its line, words and time line.
  turn: { paddingTop: spacing.lgx, paddingBottom: spacing.md, gap: spacing.sm },
  // A chat row's time line, its Reply in the copy button's 24pt box.
  turnMeta: { paddingHorizontal: spacing.lg, paddingBottom: spacing.sm },
  // Under a reply it sits in the row's own bottom padding, right under the words as a chat's does.
  turnMetaUnderRow: { marginTop: -spacing.sm },
  metaButton: {
    width: 24,
    height: 24,
    marginLeft: -5,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: radii.control
  },
  turnNotice: { paddingHorizontal: spacing.lg, paddingVertical: spacing.sm },
  metaPressed: { backgroundColor: colors.bgRaised },
  transcript: { paddingVertical: spacing.md },
  label: { color: colors.textSecondary, fontSize: typography.metaSize },
  grow: { flex: 1 },
  repliesSlot: { flex: 1, minWidth: 0, alignItems: 'flex-start' },
  centered: { textAlign: 'center' }
}))
