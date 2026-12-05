import { useEffect, useRef } from 'react'
import { AccessibilityInfo, Pressable, Text, View } from 'react-native'
import { X } from 'lucide-react-native'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { feedback, radii, spacing, type } from '../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../theme/themed-styles'
import { useMobileColors } from '../../theme/use-mobile-color-scheme'
import { WORKTREE_ROW_LAYOUT } from '../../worktree/row-presentation/worktree-list-row-layout'
import type { DefaultBranchNotice } from './default-branch-notice'

const TARGET = 44

/** The one-time default-branch notice: a row under the host header, on the list's text rail. */
export function DefaultBranchNoticeRow({ notice }: { notice: DefaultBranchNotice }) {
  const t = useMobileTranslation()
  const styles = useThemedStyles(stylesSheet)
  const colors = useMobileColors()
  const { kind, branch } = notice
  const text =
    kind === 'shown'
      ? branch
        ? t('hostScreen.defaultBranchNotice.showing', 'Showing {{branch}}', { branch })
        : t('hostScreen.defaultBranchNotice.showingDefault', 'Showing default branch')
      : branch
        ? t('hostScreen.defaultBranchNotice.hidden', '{{branch}} hidden', { branch })
        : t('hostScreen.defaultBranchNotice.hiddenDefault', 'Default branch hidden')
  const actionLabel =
    kind === 'shown'
      ? t('hostScreen.defaultBranchNotice.undo', 'Undo')
      : t('hostScreen.defaultBranchNotice.show', 'Show')

  // The button keeps its place as Show turns into Undo, so focus stays on it; say what changed.
  const lastKind = useRef(kind)
  useEffect(() => {
    if (lastKind.current !== kind) {
      AccessibilityInfo.announceForAccessibility(`${text}. ${actionLabel}`)
    }
    lastKind.current = kind
  }, [kind, text, actionLabel])

  return (
    <View style={styles.row} testID="default-branch-notice">
      <NoticeLabel text={text} name={branch} />
      <Pressable
        key="action"
        onPress={kind === 'shown' ? notice.undo : notice.show}
        accessibilityRole="button"
        style={({ pressed }) => [
          styles.actionHit,
          kind === 'shown' && styles.actionHitAnswered,
          pressed && styles.pressed
        ]}
      >
        <View style={styles.actionPill}>
          <Text style={styles.actionText}>{actionLabel}</Text>
        </View>
      </Pressable>
      {kind === 'hidden' ? (
        <Pressable
          key="dismiss"
          onPress={notice.dismiss}
          accessibilityRole="button"
          accessibilityLabel={t('hostScreen.defaultBranchNotice.dismiss', 'Dismiss')}
          style={({ pressed }) => [styles.dismissHit, pressed && styles.pressed]}
        >
          <X size={16} color={colors.textMuted} strokeWidth={2.2} />
        </Pressable>
      ) : null}
    </View>
  )
}

/** The name clips first; the words around it never do. */
function NoticeLabel({ text, name }: { text: string; name: string | null }) {
  const styles = useThemedStyles(stylesSheet)
  const at = name ? text.indexOf(name) : -1
  if (!name || at < 0) {
    return (
      <Text style={[styles.label, styles.labelWords]} numberOfLines={1}>
        {text}
      </Text>
    )
  }
  // A one-line text drops an edge space on the page, so the space between parts is a margin.
  const before = text.slice(0, at).trimEnd()
  const after = text.slice(at + name.length)
  const afterTrimmed = after.trimStart()
  return (
    <View style={styles.label} accessible accessibilityLabel={text}>
      {before ? (
        <Text
          style={[styles.labelWords, before.length < at && styles.spaceAfter]}
          numberOfLines={1}
        >
          {before}
        </Text>
      ) : null}
      <Text style={styles.labelName} numberOfLines={1} ellipsizeMode="tail">
        {name}
      </Text>
      {afterTrimmed ? (
        <Text
          style={[styles.labelWords, afterTrimmed.length < after.length && styles.spaceBefore]}
          numberOfLines={1}
        >
          {afterTrimmed}
        </Text>
      ) : null}
    </View>
  )
}

const stylesSheet = themedStyleSheet((colors) => ({
  // The X's glyph ends on the list's right rail (16 pt), its 44 pt target 2 pt from the edge.
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    height: TARGET,
    marginBottom: spacing.xs,
    paddingLeft: WORKTREE_ROW_LAYOUT.textInset,
    paddingRight: WORKTREE_ROW_LAYOUT.accentWidth
  },
  label: { flex: 1, flexDirection: 'row', minWidth: 0 },
  labelWords: {
    ...type.rowSubtitle,
    flexShrink: 0,
    color: colors.textSecondary
  },
  // minWidth 0: on the page a flex item otherwise keeps its whole text and pushes Show off screen.
  labelName: {
    ...type.rowSubtitle,
    flexShrink: 1,
    minWidth: 0,
    color: colors.textPrimary,
    fontWeight: '500'
  },
  // About one space at 13 pt.
  spaceAfter: { marginRight: spacing.xs },
  spaceBefore: { marginLeft: spacing.xs },
  actionHit: {
    flexShrink: 0,
    height: TARGET,
    justifyContent: 'center',
    marginLeft: spacing.md
  },
  // Without the X, Undo's outline ends on the right rail.
  actionHitAnswered: { marginRight: spacing.lg - WORKTREE_ROW_LAYOUT.accentWidth },
  actionPill: {
    height: 28,
    paddingHorizontal: spacing.md,
    borderWidth: 1,
    borderColor: colors.choiceBorder,
    borderRadius: radii.control,
    justifyContent: 'center'
  },
  actionText: { ...type.buttonCompact, color: colors.textPrimary },
  dismissHit: {
    flexShrink: 0,
    width: TARGET,
    height: TARGET,
    alignItems: 'center',
    justifyContent: 'center',
    marginLeft: spacing.sm
  },
  pressed: { opacity: feedback.pressedOpacity }
}))
