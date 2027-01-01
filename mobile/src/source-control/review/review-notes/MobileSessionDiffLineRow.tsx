import { View, Text, Pressable } from 'react-native'
import { MessageSquare, Plus, X } from 'lucide-react-native'
import { MobileSyntaxSegments } from '../../../components/code-presentation/MobileSyntaxSegments'
import { MessageBox } from '../../../components/composer-input/MessageBox'
import { ReadFirst } from '../../../components/bottom-drawer/ReadFirst'
import { composerInputStylesSheet } from '../../../components/composer-input/composer-input-styles'
import { pressedStyle, spacing } from '../../../theme/mobile-theme'
import { useMobileColors } from '../../../theme/use-mobile-color-scheme'
import { useMobileTranslation } from '../../../i18n/use-mobile-translation'
import { stylesSheet } from '../../../session/mobile-session-styles'
import type { DiffComment } from '#shared/file-review/diff-comment-types'
import type { RenderableDiffLine } from './mobile-review-comment-state'
import { useThemedStyles } from '../../../theme/themed-styles'
import { DIFF_LINE_ID_PREFIX } from '../diff-state/mobile-diff-format'

/** An unwrapped line and the gap under it. */
export const DIFF_ROW_HEIGHT = 22 + spacing.xs

export function DiffLineRow({
  line,
  title,
  index,
  comments,
  activeCommentLine,
  activeLineGone,
  commentDraft,
  commentsBusy,
  onStartComment,
  onCancelComment,
  onDraftChange,
  onSubmitComment,
  onDeleteComment
}: {
  line: RenderableDiffLine
  title: string
  index: number
  comments: DiffComment[]
  activeCommentLine: number | null
  /** An edit took the active line away, so its note has nowhere to go. */
  activeLineGone: boolean
  commentDraft: string
  commentsBusy: boolean
  onStartComment: (lineNumber: number) => void
  onCancelComment: () => void
  onDraftChange: (value: string) => void
  onSubmitComment: () => void
  onDeleteComment: (commentId: string) => void
}) {
  const colors = useMobileColors()
  const styles = useThemedStyles(stylesSheet)
  const composerInputStyles = useThemedStyles(composerInputStylesSheet)
  const t = useMobileTranslation()
  const commentLine = line.newLineNumber
  const isCommenting = commentLine !== undefined && activeCommentLine === commentLine
  const canComment = commentLine !== undefined
  // Why: review notes anchor to the modified side, so show that line number in the single mobile gutter.
  const gutterLineNumber = line.newLineNumber ?? line.oldLineNumber ?? ''
  const note =
    line.kind === 'no-final-newline'
      ? t('sourceControl.diff.noFinalNewline', 'No newline at end of file')
      : null
  return (
    <View
      style={styles.diffLineBlock}
      {...(line.kind !== 'delete' && commentLine !== undefined
        ? { nativeID: `${DIFF_LINE_ID_PREFIX}${commentLine}` }
        : {})}
    >
      <View
        style={[
          styles.diffLine,
          line.kind === 'add' && styles.diffLineAdded,
          line.kind === 'delete' && styles.diffLineDeleted
        ]}
      >
        <Text style={styles.diffGutter}>{gutterLineNumber}</Text>
        <Text
          selectable
          style={[styles.diffText, note !== null && styles.diffNoteText]}
          accessibilityLabel={
            note ??
            t('session.diffLineRow.diffLineLabel', '{{title}} diff line {{line}}', {
              title,
              line: index + 1
            })
          }
        >
          {note ?? (
            <>
              <Text
                style={[
                  styles.diffPrefix,
                  line.kind === 'add' && styles.diffPrefixAdded,
                  line.kind === 'delete' && styles.diffPrefixDeleted
                ]}
              >
                {line.kind === 'add' ? '+ ' : line.kind === 'delete' ? '- ' : '  '}
              </Text>
              <MobileSyntaxSegments segments={line.segments} />
            </>
          )}
        </Text>
        {canComment ? (
          <Pressable
            style={({ pressed }) => [
              styles.diffCommentAddButton,
              pressed && styles.diffCommentAddButtonPressed,
              commentsBusy && styles.diffCommentButtonDisabled
            ]}
            disabled={commentsBusy}
            accessibilityRole="button"
            onPress={() => {
              if (commentLine !== undefined) {
                onStartComment(commentLine)
              }
            }}
            accessibilityLabel={t('session.diffLineRow.addNoteLabel', 'Add note on line {{line}}', {
              line: commentLine
            })}
          >
            <Plus size={12} color={colors.textSecondary} strokeWidth={2.3} />
          </Pressable>
        ) : null}
      </View>
      {comments.length > 0 ? (
        <View style={styles.diffCommentList}>
          {comments.map((comment) => (
            <ReadFirst alike key={comment.id} style={styles.diffCommentCard}>
              <View style={styles.diffCommentHeader}>
                <MessageSquare size={12} color={colors.textMuted} strokeWidth={2.2} />
                <Text style={styles.diffCommentMeta}>
                  {t('session.diffLineRow.lineNumber', 'Line {{line}}', {
                    line: comment.lineNumber
                  })}
                </Text>
                <Pressable
                  style={({ pressed }) => [styles.diffCommentDeleteButton, pressed && pressedStyle]}
                  disabled={commentsBusy}
                  accessibilityRole="button"
                  onPress={() => onDeleteComment(comment.id)}
                  accessibilityLabel={t(
                    'session.diffLineRow.deleteNoteLabel',
                    'Delete note on line {{line}}',
                    {
                      line: comment.lineNumber
                    }
                  )}
                >
                  <X size={12} color={colors.textMuted} strokeWidth={2.2} />
                </Pressable>
              </View>
              <Text style={styles.diffCommentBody}>{comment.body}</Text>
            </ReadFirst>
          ))}
        </View>
      ) : null}
      {isCommenting && activeLineGone ? (
        <Text style={styles.diffNoteLineGone} accessibilityLiveRegion="polite">
          {t(
            'components.diffReviewDrawers.rangeGone',
            'These lines have changed. Close this and pick them again. Your note is kept.'
          )}
        </Text>
      ) : null}
      {isCommenting ? (
        <MessageBox
          style={styles.diffCommentComposer}
          value={commentDraft}
          onChangeText={onDraftChange}
          placeholder={t('session.diffLineRow.notePlaceholder', 'Add review note')}
          editable={!commentsBusy}
          autoFocus
          onSend={onSubmitComment}
          canSend={commentDraft.trim().length > 0 && !commentsBusy && !activeLineGone}
          sendAccessibilityLabel={t('session.diffLineRow.saveNote', 'Save note')}
          leading={
            <Pressable
              style={({ pressed }) => [
                composerInputStyles.ghostButton,
                pressed && composerInputStyles.pressed
              ]}
              disabled={commentsBusy}
              onPress={onCancelComment}
              accessibilityRole="button"
              accessibilityLabel={t('common.cancel', 'Cancel')}
            >
              <X size={19} color={colors.textSecondary} strokeWidth={2} />
            </Pressable>
          }
        />
      ) : null}
    </View>
  )
}
