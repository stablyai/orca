import type { ReactElement } from 'react'
import { Pressable, Text, View, type LayoutChangeEvent } from 'react-native'
import {
  getPRCommentGroupId,
  type PRCommentGroup
} from '../../../../../../src/shared/source-control/review-comments/pr-comment-groups'
import { shownRowCount, visibleWithOverflow } from '../../../../../../src/shared/list-overflow'
import { useMobileTranslation } from '../../../../i18n/use-mobile-translation'
import { pressedStyle, type } from '../../../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../../../theme/themed-styles'

// Each row parses Markdown; page so a long timeline cannot stall the JS thread.
export const COMMENT_PAGE = 12

/** One page of comment rows, with the button for the hidden ones where those belong. */
export function PrCommentRows({
  groups,
  row,
  limit,
  setLimit,
  keep,
  onLastLayout,
  onShowAll
}: {
  groups: readonly PRCommentGroup[]
  row: (group: PRCommentGroup) => ReactElement
  limit: number
  setLimit: (limit: number) => void
  /** Rows shown even past the limit. */
  keep?: (group: PRCommentGroup) => boolean
  onLastLayout?: (event: LayoutChangeEvent) => void
  /** Offered at the end when the filter hides other comments. */
  onShowAll?: () => void
}) {
  const t = useMobileTranslation()
  const { visible, hiddenCount } = visibleWithOverflow(groups, limit, keep)
  const rows = visible.map((group) => (
    <View
      key={getPRCommentGroupId(group)}
      onLayout={group === groups.at(-1) ? onLastLayout : undefined}
    >
      {row(group)}
    </View>
  ))
  if (hiddenCount > 0) {
    const more = (
      <MoreButton
        key="more"
        label={t('pullRequest.commentsSection.showMore', 'Show {{count}} more', {
          count: shownRowCount(hiddenCount, COMMENT_PAGE)
        })}
        onPress={() => setLimit(limit + COMMENT_PAGE)}
      />
    )
    rows.splice(limit, 0, more)
  } else if (onShowAll) {
    const label = t('pullRequest.screens.showAll', 'Show all')
    rows.push(<MoreButton key="all" label={label} onPress={onShowAll} />)
  }
  return rows
}

function MoreButton({ label, onPress }: { label: string; onPress: () => void }) {
  const styles = useThemedStyles(stylesSheet)
  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="button"
      style={({ pressed }) => [styles.showMoreButton, pressed && pressedStyle]}
    >
      <Text style={styles.showMore}>{label}</Text>
    </Pressable>
  )
}

const stylesSheet = themedStyleSheet((colors) => ({
  showMoreButton: { minHeight: 44, justifyContent: 'center' },
  showMore: { ...type.buttonCompact, color: colors.textPrimary, textAlign: 'center' }
}))
