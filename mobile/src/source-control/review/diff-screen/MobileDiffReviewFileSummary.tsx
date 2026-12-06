import { StyleSheet } from 'react-native'
import type { DiffComment } from '../../../../../src/shared/file-review/diff-comment-types'
import { useMobileTranslation } from '../../../i18n/use-mobile-translation'
import { useReduceMotion } from '../../../platform/accessibility/use-reduced-motion'
import type { MobileDiffReviewQueueItem } from '../diff-state/mobile-diff-review-queue'
import { cn, MotionSurface, Pressable, View } from '../../../ui/primitives'
import { Text } from '../../../ui/components/Text'
import { StatusBadge } from '../../../ui/components/Badge'
import { CheckGlyph } from '../../../ui/glyphs'
import { Icon } from '../../../ui/icon'
import { pressFillStyle, pressScaleStyle } from '../../../ui/press'
import { useUiColors } from '../../../ui/theme/use-ui-colors'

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
  const colors = useUiColors()
  const t = useMobileTranslation()
  // The nav title and subtitle name the file, its folder and its area; the strip keeps what they don't.
  const viewable = canMarkMobileDiffReviewItemViewed(item)
  const hasRow = Boolean(item.added || item.removed || item.changedSinceReview || viewable)
  if (!hasRow && hiddenThreadCount === 0 && !item.oldPath && fileNotes.length === 0) {
    return null
  }
  return (
    <View className="gap-1 bg-background px-4 py-2">
      <View className="flex-row items-center gap-2">
        <MobileDiffLineStats added={item.added} removed={item.removed} />
        {item.changedSinceReview ? (
          <StatusBadge
            label={t('components.diffReviewFileSummary.changed', 'Changed')}
            tone="warning"
          />
        ) : null}
        <View className="flex-1" />
        {viewable ? (
          <ViewedCheckbox
            viewed={item.isReviewed}
            onPress={() => onToggleViewed(item)}
            accessibilityLabel={t('components.diffReviewFileSummary.viewed', 'Viewed')}
          />
        ) : null}
      </View>
      {hiddenThreadCount > 0 ? (
        <Text variant="footnote" tone="muted" numberOfLines={2}>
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
        <Text variant="footnote" tone="muted" numberOfLines={1}>
          {t('components.diffReviewFileSummary.renamedFrom', 'Renamed from {{oldPath}}', {
            oldPath: item.oldPath
          })}
        </Text>
      ) : null}
      {fileNotes.length > 0 ? (
        <View className="gap-1 pt-2">
          {fileNotes.map((note) => (
            <Pressable
              key={note.id}
              onPress={() => onEditNote(note)}
              accessibilityRole="button"
              accessibilityLabel={t(
                'components.diffReviewFileSummary.editFileNote',
                'Edit file note'
              )}
            >
              {({ pressed }) => (
                <MotionSurface
                  className="min-h-11 gap-1 rounded-md p-2"
                  style={pressFillStyle(pressed, colors.fillPressed, colors.fill)}
                >
                  <Text variant="footnote" tone="muted" numberOfLines={2}>
                    {note.body}
                  </Text>
                  {staleCommentIds.has(note.id) ? (
                    <StatusBadge
                      label={t('components.diffReviewFileSummary.stale', 'Stale')}
                      tone="warning"
                    />
                  ) : null}
                </MotionSurface>
              )}
            </Pressable>
          ))}
        </View>
      ) : null}
      <View
        pointerEvents="none"
        className="absolute right-0 bottom-0 left-0 bg-separator"
        style={{ height: StyleSheet.hairlineWidth }}
      />
    </View>
  )
}

export function MobileDiffLineStats({ added, removed }: { added?: number; removed?: number }) {
  return (
    <>
      {added ? (
        <Text variant="mono" tone="success">
          +{added}
        </Text>
      ) : null}
      {removed ? (
        <Text variant="mono" tone="danger">
          −{removed}
        </Text>
      ) : null}
    </>
  )
}

// The 12 around the 20 box grows it to a 44 touch box.
const CHECKBOX_HIT_SLOP = 12

export function ViewedCheckbox({
  viewed,
  onPress,
  accessibilityLabel
}: {
  viewed: boolean
  onPress: () => void
  accessibilityLabel: string
}) {
  const colors = useUiColors()
  const reduceMotion = useReduceMotion()
  return (
    <Pressable
      onPress={onPress}
      hitSlop={CHECKBOX_HIT_SLOP}
      accessibilityRole="checkbox"
      accessibilityState={{ checked: viewed }}
      accessibilityLabel={accessibilityLabel}
    >
      {({ pressed }) => (
        // Not in Paper: a 20 box, a 2 pt edge in input, brand when checked.
        <MotionSurface
          className={cn(
            'size-5 items-center justify-center rounded-sm border-2',
            viewed ? 'border-brand bg-brand' : 'border-input'
          )}
          style={pressScaleStyle(pressed, reduceMotion)}
        >
          {viewed ? <Icon icon={CheckGlyph} size={16} color={colors.brandForeground} /> : null}
        </MotionSurface>
      )}
    </Pressable>
  )
}
