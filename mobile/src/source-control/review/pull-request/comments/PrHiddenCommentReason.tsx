import { Text } from 'react-native'
import type { PRComment } from '../../../../../../src/shared/github/comments/comment-types'
import { hiddenCommentLabel } from '../../../../../../src/shared/github/comments/hidden-comment-label'
import { useMobileTranslation } from '../../../../i18n/use-mobile-translation'
import { type } from '../../../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../../../theme/themed-styles'
import { prCommentAuthorName } from './pr-comment-actions'

/** Says why GitHub hides the comment; draws nothing for a visible one. */
export function PrHiddenCommentReason({ comment }: { comment: PRComment }) {
  const styles = useThemedStyles(stylesSheet)
  const t = useMobileTranslation()
  return comment.hiddenReason ? (
    <Text style={styles.reason} numberOfLines={1}>
      {hiddenCommentLabel(comment.hiddenReason, prCommentAuthorName(comment.author), t)}
    </Text>
  ) : null
}

const stylesSheet = themedStyleSheet((colors) => ({
  reason: { ...type.meta, color: colors.textMuted }
}))
