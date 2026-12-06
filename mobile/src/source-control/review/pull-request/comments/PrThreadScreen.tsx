import { MessageCircle } from 'lucide-react-native'
import {
  getPRCommentGroupRoot,
  type PRCommentGroup
} from '../../../../../../src/shared/source-control/review-comments/pr-comment-groups'
import { threadDiffLines } from '../../../../../../src/shared/github/comments/pr-comment-diff-hunk'
import { useMobileTranslation } from '../../../../i18n/use-mobile-translation'
import { openExternalLink } from '../../../../platform/external-links/external-link'
import { useKeyboardOcclusion } from '../../../../platform/keyboard/keyboard-occlusion'
import { isResolvableComment } from './pr-comment-actions'
import { ScrollView, View } from '../../../../ui/primitives'
import { Text } from '../../../../ui/components/Text'
import { EmptyState } from '../../../../ui/components/EmptyState'
import { PrMarkdown } from '../PrMarkdown'
import { PRCommentComposer } from './PRCommentComposer'
import { PrCommentAvatar } from './PrCommentAvatar'
import { PrMiniButton } from '../PrMiniButton'
import { PrThreadCode } from './PrThreadCode'
import {
  PR_COMMENT_AVATAR,
  PrCommentFileLink,
  prCommentAuthorName,
  prCommentLocation,
  type PrThreadActions
} from './PrThreadRow'
import { commentRelativeTime } from './pr-comment-relative-time'
import { ScreenFrame } from '../pr-tab-screen-frame'

// A review thread read like a message thread: where it is, who said what, then a reply box.
export function PrThreadScreen({
  thread,
  actions,
  error,
  focusReply,
  onOpenFile,
  now,
  onBack,
  backLabel,
  bottomInset
}: {
  /** A review thread, or a conversation comment read in full (no replies, no reply box). */
  thread: PRCommentGroup | null
  actions?: PrThreadActions
  /** The last reply/resolve failure; the list that also shows it sits under this screen. */
  error: string | null
  /** Opened from Reply, so the reply box takes focus. */
  focusReply: boolean
  onOpenFile?: (filePath: string) => void
  now: number
  onBack: () => void
  /** Where back goes, for screen readers; the Comments page by default. */
  backLabel?: string
  bottomInset: number
}) {
  const t = useMobileTranslation()
  const keyboardHeight = useKeyboardOcclusion()
  if (!thread) {
    return (
      <ScreenFrame
        title={t('pullRequest.screens.thread', 'Thread')}
        onBack={onBack}
        backLabel={backLabel ?? t('pullRequest.screens.backToComments', 'Back to comments')}
      >
        <EmptyState
          icon={MessageCircle}
          title={t(
            'pullRequest.screens.threadGone',
            'This thread is no longer on the pull request.'
          )}
        />
      </ScreenFrame>
    )
  }
  const root = getPRCommentGroupRoot(thread)
  const replies = thread.kind === 'thread' ? thread.replies : []
  const messages = [root, ...replies]
  const location = prCommentLocation(root)
  const filePath = root.path
  const canResolve = actions !== undefined && isResolvableComment(root)
  return (
    <ScreenFrame
      title={
        thread.kind === 'thread'
          ? t('pullRequest.screens.thread', 'Thread')
          : t('pullRequest.screens.comment', 'Comment')
      }
      subtitle={
        messages.length === 1
          ? t('pullRequest.screens.threadSubtitle_one', '{{author}} · {{count}} message', {
              author: prCommentAuthorName(root.author),
              count: 1
            })
          : t('pullRequest.screens.threadSubtitle_other', '{{author}} · {{count}} messages', {
              author: prCommentAuthorName(root.author),
              count: messages.length
            })
      }
      onBack={onBack}
      backLabel={backLabel ?? t('pullRequest.screens.backToComments', 'Back to comments')}
      trailing={
        canResolve ? (
          <PrMiniButton
            label={
              root.isResolved
                ? t('pullRequest.commentCard.unresolve', 'Unresolve')
                : t('pullRequest.commentCard.resolve', 'Resolve')
            }
            onPress={() => void actions.toggleResolve(root)}
            busy={root.threadId ? actions.isResolveBusy(root.threadId) : false}
          />
        ) : undefined
      }
      footer={
        actions && thread.kind === 'thread' ? (
          <View
            className="bg-background px-4 pt-2"
            style={
              keyboardHeight > 0
                ? { marginBottom: keyboardHeight, paddingBottom: BAR_BOTTOM_KEYBOARD }
                : { paddingBottom: Math.max(bottomInset, BAR_BOTTOM) }
            }
          >
            <PRCommentComposer
              placeholder={t('pullRequest.screens.replyPlaceholder', 'Reply…')}
              submitLabel={t('pullRequest.commentCard.reply', 'Reply')}
              submitting={actions.isReplyBusy(root.id)}
              draftKey={actions.draftKey(root.id)}
              onSubmit={(body) => actions.reply(root, body)}
              autoFocus={focusReply}
              inline
            />
          </View>
        ) : null
      }
    >
      <ScrollView
        contentContainerClassName="gap-4 px-4 pt-2"
        keyboardShouldPersistTaps="handled"
        automaticallyAdjustKeyboardInsets
      >
        {location ? (
          <PrCommentFileLink
            location={location}
            onPress={
              filePath && onOpenFile
                ? () => onOpenFile(filePath)
                : root.url
                  ? () => openExternalLink(root.url)
                  : undefined
            }
          />
        ) : null}
        {root.diffHunk && root.line ? (
          <PrThreadCode lines={threadDiffLines(root.diffHunk, root.line, root.startLine)} />
        ) : null}
        {messages.map((comment) => (
          <View key={comment.id} className="gap-1">
            <View className="flex-row items-center gap-3">
              <PrCommentAvatar login={comment.author} size={PR_COMMENT_AVATAR} />
              <View className="min-w-0 flex-1 flex-row items-baseline gap-1.5">
                <Text variant="footnote" weight="semibold" numberOfLines={1} className="shrink">
                  {prCommentAuthorName(comment.author)}
                </Text>
                <Text variant="footnote" tone="muted" numberOfLines={1} className="shrink-0">
                  {commentRelativeTime(comment.createdAt, now, t)}
                </Text>
              </View>
            </View>
            {/* Under the name: the avatar's 32 and the 12 gap. */}
            <View className="ml-11">
              <PrMarkdown content={comment.body} url={comment.url} />
            </View>
          </View>
        ))}
        {error ? (
          <Text variant="footnote" tone="danger">
            {error}
          </Text>
        ) : null}
      </ScrollView>
    </ScreenFrame>
  )
}

// Paper's toolbar padding under the composer: 8 over the keyboard, at least 12 above the home indicator.
const BAR_BOTTOM_KEYBOARD = 8
const BAR_BOTTOM = 12
