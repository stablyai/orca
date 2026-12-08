import { MessageSquare, Plus, X } from 'lucide-react-native'
import { MobileSyntaxSegments } from '../../../components/code-presentation/MobileSyntaxSegments'
import { MessageBox } from '../../../components/composer-input/MessageBox'
import { useMobileColors } from '../../../theme/use-mobile-color-scheme'
import { useMobileTranslation } from '../../../i18n/use-mobile-translation'
import type { DiffComment } from '../../../../../src/shared/file-review/diff-comment-types'
import type { RenderableDiffLine } from './mobile-review-comment-state'
import { cn, MotionSurface, Pressable, View } from '../../../ui/primitives'
import { Text } from '../../../ui/components/Text'
import { IconButton } from '../../../ui/components/IconButton'
import { Icon } from '../../../ui/icon'
import { pressFillStyle } from '../../../ui/press'
import { useUiColors } from '../../../ui/theme/use-ui-colors'

// The 24 note buttons on a code line grow to a 44 touch box.
const SMALL_HIT_SLOP = 10

export function DiffLineRow({
  line,
  title,
  index,
  comments,
  activeCommentLine,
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
  commentDraft: string
  commentsBusy: boolean
  onStartComment: (lineNumber: number) => void
  onCancelComment: () => void
  onDraftChange: (value: string) => void
  onSubmitComment: (lineNumber: number) => void
  onDeleteComment: (commentId: string) => void
}) {
  const domain = useMobileColors()
  const colors = useUiColors()
  const t = useMobileTranslation()
  const commentLine = line.newLineNumber
  const isCommenting = commentLine !== undefined && activeCommentLine === commentLine
  const canComment = commentLine !== undefined
  // Why: review notes anchor to the modified side, so show that line number in the single mobile gutter.
  const gutterLineNumber = line.newLineNumber ?? line.oldLineNumber ?? ''
  // Added and deleted lines keep GitHub's grounds and git decoration edges (domain colours).
  const changedLine =
    line.kind === 'add'
      ? { backgroundColor: domain.diffAddedBg, borderLeftColor: domain.gitDecorationAdded }
      : line.kind === 'delete'
        ? { backgroundColor: domain.diffDeletedBg, borderLeftColor: domain.gitDecorationDeleted }
        : undefined
  return (
    <View className="mb-1">
      <View
        className={cn(
          'flex-row items-start border-l-2 pr-2',
          changedLine === undefined && 'border-background'
        )}
        style={changedLine}
      >
        {/* Not in Paper: the gutter keeps its 42, so notes line up under the code at 44. */}
        <Text variant="mono" tone="muted" className="w-[42px] pr-2 text-right">
          {gutterLineNumber}
        </Text>
        <Text
          variant="mono"
          selectable
          className="flex-1"
          accessibilityLabel={t(
            'session.diffLineRow.diffLineLabel',
            '{{title}} diff line {{line}}',
            {
              title,
              line: index + 1
            }
          )}
        >
          <Text
            variant="mono"
            tone={line.kind === 'add' || line.kind === 'delete' ? 'inherit' : 'muted'}
            style={
              line.kind === 'add'
                ? { color: domain.gitDecorationAdded }
                : line.kind === 'delete'
                  ? { color: domain.gitDecorationDeleted }
                  : undefined
            }
          >
            {line.kind === 'add' ? '+ ' : line.kind === 'delete' ? '- ' : '  '}
          </Text>
          <MobileSyntaxSegments segments={line.segments} />
        </Text>
        {canComment ? (
          <Pressable
            disabled={commentsBusy}
            hitSlop={SMALL_HIT_SLOP}
            onPress={() => {
              if (commentLine !== undefined) {
                onStartComment(commentLine)
              }
            }}
            accessibilityLabel={t('session.diffLineRow.addNoteLabel', 'Add note on line {{line}}', {
              line: commentLine
            })}
          >
            {({ pressed }) => (
              <MotionSurface
                className="size-6 items-center justify-center rounded-sm"
                style={pressFillStyle(pressed, colors.fillPressed)}
              >
                <Icon
                  icon={Plus}
                  size={16}
                  color={commentsBusy ? colors.faintForeground : colors.mutedForeground}
                />
              </MotionSurface>
            )}
          </Pressable>
        ) : null}
      </View>
      {comments.length > 0 ? (
        <View className="mt-1 mr-2 ml-11 gap-1">
          {comments.map((comment) => (
            <View key={comment.id} className="rounded-md bg-fill px-2 py-1">
              <View className="mb-0.5 flex-row items-center gap-1">
                <Icon icon={MessageSquare} size={16} color={colors.mutedForeground} />
                <Text variant="footnote" tone="muted" className="flex-1">
                  {t('session.diffLineRow.lineNumber', 'Line {{line}}', {
                    line: comment.lineNumber
                  })}
                </Text>
                <Pressable
                  disabled={commentsBusy}
                  hitSlop={SMALL_HIT_SLOP}
                  onPress={() => onDeleteComment(comment.id)}
                  accessibilityLabel={t(
                    'session.diffLineRow.deleteNoteLabel',
                    'Delete note on line {{line}}',
                    {
                      line: comment.lineNumber
                    }
                  )}
                >
                  {({ pressed }) => (
                    <MotionSurface
                      className="size-6 items-center justify-center rounded-sm"
                      style={pressFillStyle(pressed, colors.fillPressed)}
                    >
                      <Icon icon={X} size={16} color={colors.mutedForeground} />
                    </MotionSurface>
                  )}
                </Pressable>
              </View>
              <Text variant="footnote">{comment.body}</Text>
            </View>
          ))}
        </View>
      ) : null}
      {isCommenting ? (
        <View className="mt-1 mr-2 ml-11">
          <MessageBox
            value={commentDraft}
            onChangeText={onDraftChange}
            placeholder={t('session.diffLineRow.notePlaceholder', 'Add review note')}
            editable={!commentsBusy}
            autoFocus
            onSend={() => {
              if (commentLine !== undefined) {
                onSubmitComment(commentLine)
              }
            }}
            canSend={commentDraft.trim().length > 0 && !commentsBusy}
            sendAccessibilityLabel={t('session.diffLineRow.saveNote', 'Save note')}
            leading={
              <IconButton
                icon={X}
                disabled={commentsBusy}
                onPress={onCancelComment}
                accessibilityLabel={t('common.cancel', 'Cancel')}
              />
            }
          />
        </View>
      ) : null}
    </View>
  )
}
