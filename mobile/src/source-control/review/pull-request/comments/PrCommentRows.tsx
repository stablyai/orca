import type { ReactElement, Ref } from 'react'
import { Pressable, Text, View, type HostInstance } from 'react-native'
import {
  getPRCommentGroupId,
  type PRCommentGroup
} from '../../../../../../src/shared/source-control/review-comments/pr-comment-groups'
import { visibleWithOverflow } from '../../../../../../src/shared/list-overflow'
import { useMobileTranslation } from '../../../../i18n/use-mobile-translation'
import { pressedStyle, type } from '../../../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../../../theme/themed-styles'

// Each row parses Markdown; page so a long timeline cannot stall the JS thread.
const COMMENT_PAGE = 12

/** One page of comment rows, with "Show more" where the hidden ones belong. */
export function PrCommentRows({
  groups,
  row,
  pages,
  onMore,
  keep,
  rowRef
}: {
  groups: readonly PRCommentGroup[]
  row: (group: PRCommentGroup) => ReactElement
  pages: number
  onMore: () => void
  /** Rows shown even past the page. */
  keep?: (group: PRCommentGroup) => boolean
  rowRef?: (group: PRCommentGroup) => Ref<HostInstance> | undefined
}) {
  const styles = useThemedStyles(stylesSheet)
  const t = useMobileTranslation()
  const limit = pages * COMMENT_PAGE
  const { visible, hiddenCount } = visibleWithOverflow(groups, limit, keep)
  const rows = visible.map((group) => (
    <View key={getPRCommentGroupId(group)} ref={rowRef?.(group)}>
      {row(group)}
    </View>
  ))
  if (hiddenCount > 0) {
    rows.splice(
      limit,
      0,
      <Pressable
        key="more"
        onPress={onMore}
        accessibilityRole="button"
        style={({ pressed }) => [styles.showMoreButton, pressed && pressedStyle]}
      >
        <Text style={styles.showMore}>
          {t('pullRequest.commentsSection.showMore', 'Show {{count}} more', {
            count:
              visibleWithOverflow(groups, limit + COMMENT_PAGE, keep).visible.length -
              visible.length
          })}
        </Text>
      </Pressable>
    )
  }
  return rows
}

const stylesSheet = themedStyleSheet((colors) => ({
  showMoreButton: { minHeight: 44, justifyContent: 'center' },
  showMore: { ...type.buttonCompact, color: colors.textPrimary, textAlign: 'center' }
}))
