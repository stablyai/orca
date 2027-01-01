import { Pressable, StyleSheet, Text, View } from 'react-native'
import { Check } from 'lucide-react-native'
import type { DiffComment } from '#shared/file-review/diff-comment-types'
import { layout, pressedStyle, radii, spacing, type, typography } from '../../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../../theme/themed-styles'
import { useMobileColors } from '../../../theme/use-mobile-color-scheme'
import { useMobileTranslation } from '../../../i18n/use-mobile-translation'
import type { MobileDiffReviewQueueItem } from '../diff-state/mobile-diff-review-queue'
import { mobileDiffReviewStylesSheet } from './mobile-diff-review-screen-styles'

type Props = {
  fileNotes: DiffComment[]
  item: MobileDiffReviewQueueItem
  staleCommentIds: ReadonlySet<string>
  onEditNote: (comment: DiffComment) => void
  onToggleViewed: (item: MobileDiffReviewQueueItem) => void
  /** GitHub threads on this file that can't sit under their lines until the branch matches the PR. */
  hiddenThreadCount: number
}

/** Uncommitted files are staged rather than viewed, and a past commit's files are read-only. */
export function canMarkMobileDiffReviewItemViewed(item: MobileDiffReviewQueueItem): boolean {
  return item.scope === 'staged' || item.scope === 'branch'
}

export function MobileDiffReviewFileSummary({
  fileNotes,
  item,
  staleCommentIds,
  onEditNote,
  onToggleViewed,
  hiddenThreadCount
}: Props) {
  const styles = useThemedStyles(stylesSheet)
  const mobileDiffReviewStyles = useThemedStyles(mobileDiffReviewStylesSheet)
  const t = useMobileTranslation()
  // The nav title and subtitle name the file, its folder and its area; the strip keeps what they don't.
  const viewable = canMarkMobileDiffReviewItemViewed(item)
  const hasRow = Boolean(item.added || item.removed || item.changedSinceReview || viewable)
  if (!hasRow && hiddenThreadCount === 0 && !item.oldPath && fileNotes.length === 0) {
    return null
  }
  return (
    <View style={styles.header}>
      <View style={styles.row}>
        <MobileDiffLineStats added={item.added} removed={item.removed} />
        {item.changedSinceReview ? (
          <Text style={styles.changed}>
            {t('components.diffReviewFileSummary.changed', 'Changed')}
          </Text>
        ) : null}
        <View style={styles.rowEnd} />
        {viewable ? (
          <ViewedCheckbox
            viewed={item.isReviewed}
            onPress={() => onToggleViewed(item)}
            accessibilityLabel={t('components.diffReviewFileSummary.viewed', 'Viewed')}
          />
        ) : null}
      </View>
      {hiddenThreadCount > 0 ? (
        <Text style={styles.meta} numberOfLines={2}>
          {hiddenThreadCount === 1
            ? t(
                'components.diffReviewFileSummary.threadsWhenInSync_one',
                'Its GitHub comment shows here once this branch matches the pull request.',
                { count: hiddenThreadCount }
              )
            : t(
                'components.diffReviewFileSummary.threadsWhenInSync_other',
                'Its {{count}} GitHub comments show here once this branch matches the pull request.',
                { count: hiddenThreadCount }
              )}
        </Text>
      ) : null}
      {item.oldPath ? (
        <Text style={styles.meta} numberOfLines={1}>
          {/* Why: a copy, or the unstaged edit of a staged rename, also carries oldPath but is not a rename. */}
          {item.status === 'renamed'
            ? t('components.diffReviewFileSummary.renamedFrom', 'Renamed from {{oldPath}}', {
                oldPath: item.oldPath
              })
            : t('sourceControl.fileRows.renamedFrom', 'from {{path}}', { path: item.oldPath })}
        </Text>
      ) : null}
      {fileNotes.length > 0 ? (
        <View style={mobileDiffReviewStyles.fileNotes}>
          {fileNotes.map((note) => (
            <Pressable
              key={note.id}
              style={({ pressed }) => [
                mobileDiffReviewStyles.fileNote,
                pressed && mobileDiffReviewStyles.fileNotePressed
              ]}
              onPress={() => onEditNote(note)}
              accessibilityRole="button"
              accessibilityLabel={t(
                'components.diffReviewFileSummary.editFileNote',
                'Edit file note'
              )}
            >
              <Text style={mobileDiffReviewStyles.fileNoteText} numberOfLines={2}>
                {note.body}
              </Text>
              {staleCommentIds.has(note.id) ? (
                <Text style={mobileDiffReviewStyles.staleText}>
                  {t('components.diffReviewFileSummary.stale', 'Stale')}
                </Text>
              ) : null}
            </Pressable>
          ))}
        </View>
      ) : null}
    </View>
  )
}

export function MobileDiffLineStats({ added, removed }: { added?: number; removed?: number }) {
  const styles = useThemedStyles(stylesSheet)
  return (
    <>
      {added ? <Text style={styles.added}>+{added}</Text> : null}
      {removed ? <Text style={styles.removed}>−{removed}</Text> : null}
    </>
  )
}

export function ViewedCheckbox({
  viewed,
  onPress,
  accessibilityLabel
}: {
  viewed: boolean
  onPress: () => void
  accessibilityLabel: string
}) {
  const colors = useMobileColors()
  const styles = useThemedStyles(stylesSheet)
  return (
    <Pressable
      onPress={onPress}
      hitSlop={spacing.md}
      accessibilityRole="checkbox"
      accessibilityState={{ checked: viewed }}
      aria-checked={viewed}
      accessibilityLabel={accessibilityLabel}
      style={({ pressed }) => [styles.box, viewed && styles.boxChecked, pressed && pressedStyle]}
    >
      {viewed ? <Check size={14} color={colors.onAccent} strokeWidth={3} /> : null}
    </Pressable>
  )
}

const stylesSheet = themedStyleSheet((colors) => ({
  header: {
    paddingHorizontal: layout.screenInset,
    paddingVertical: spacing.sm,
    gap: spacing.xs,
    backgroundColor: colors.bgBase,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: colors.borderSubtle
  },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm
  },
  rowEnd: {
    flex: 1
  },
  meta: {
    ...type.meta,
    color: colors.textMuted
  },
  added: {
    ...type.meta,
    fontFamily: typography.monoFamily,
    color: colors.statusGreen
  },
  removed: {
    ...type.meta,
    fontFamily: typography.monoFamily,
    color: colors.statusRed
  },
  changed: {
    ...type.meta,
    fontWeight: '600',
    color: colors.statusAmberText
  },
  box: {
    width: 20,
    height: 20,
    borderRadius: radii.mark,
    borderWidth: 1.5,
    borderColor: colors.textMuted,
    alignItems: 'center',
    justifyContent: 'center'
  },
  boxChecked: {
    backgroundColor: colors.accentBlue,
    borderColor: colors.accentBlue
  }
}))
