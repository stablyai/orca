import { StyleSheet } from 'react-native'
import { feedback, spacing, radii } from '../../theme/mobile-theme'
import { themedStyleSheet } from '../../theme/themed-styles'

const ACTION_TARGET = 44
// The action label's line box (13 pt text).
const ACTION_LINE = 18

export const transientToastStylesSheet = themedStyleSheet((colors) => ({
  toast: {
    position: 'absolute',
    bottom: spacing.lg,
    alignSelf: 'center',
    left: 0,
    right: 0,
    // A message longer than one line keeps clear of the screen edges.
    paddingHorizontal: spacing.lg,
    alignItems: 'center'
  },
  toastText: {
    backgroundColor: colors.bgRaised,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.borderSubtle,
    color: colors.textPrimary,
    fontSize: 13,
    paddingHorizontal: spacing.lg,
    paddingVertical: spacing.sm,
    borderRadius: radii.surface,
    overflow: 'hidden'
  },
  withAction: { flexDirection: 'row', alignItems: 'center', gap: spacing.md },
  // A long message wraps beside its action; the action keeps its width and is never pushed off.
  message: { flexShrink: 1, color: colors.textPrimary, fontSize: 13, fontWeight: '600' },
  // A 44 pt target that doesn't grow the toast: the page ignores hitSlop, so it is real padding.
  actionPress: {
    flexShrink: 0,
    minHeight: ACTION_TARGET,
    justifyContent: 'center',
    paddingHorizontal: spacing.sm,
    marginVertical: -(ACTION_TARGET - ACTION_LINE) / 2,
    marginHorizontal: -spacing.sm
  },
  action: { color: colors.textSecondary, fontSize: 13, fontWeight: '600' },
  // One line: a name in the message clips before the words around it.
  messageLine: { flexDirection: 'row', flexShrink: 1, minWidth: 0 },
  // minWidth 0: on the page a flex item otherwise keeps its whole text and pushes Show off screen.
  messageName: { flexShrink: 1, minWidth: 0 },
  messageFixed: { flexShrink: 0 },
  // About one space at 13 pt.
  messageSpaceAfter: { marginRight: spacing.xs },
  messageSpaceBefore: { marginLeft: spacing.xs },
  // On the page a centred child grows to its content; the screen's width caps the notice instead.
  noticeMotion: { maxWidth: '100%' },
  // A notice kept up until answered: 44 pt tall so Show and the X are whole targets inside it.
  notice: {
    maxWidth: '100%',
    flexDirection: 'row',
    alignItems: 'center',
    height: ACTION_TARGET,
    paddingVertical: 0,
    paddingRight: 0
  },
  noticeAnswered: { paddingRight: spacing.sm },
  noticeAction: {
    flexShrink: 0,
    height: ACTION_TARGET,
    justifyContent: 'center',
    paddingHorizontal: spacing.sm,
    marginLeft: spacing.xs
  },
  noticeDismiss: {
    flexShrink: 0,
    width: ACTION_TARGET,
    height: ACTION_TARGET,
    alignItems: 'center',
    justifyContent: 'center',
    marginLeft: spacing.xs
  },
  actionPressed: { opacity: feedback.pressedOpacity }
}))
