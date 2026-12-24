import { ActivityIndicator, ScrollView, Text, View } from 'react-native'
import { CircleCheck } from 'lucide-react-native'
import {
  getPRCommentGroupRoot,
  type PRCommentGroup
} from '../../../../../../src/shared/source-control/review-comments/pr-comment-groups'
import { threadDiffLines } from '../../../../../../src/shared/github/comments/pr-comment-diff-hunk'
import { spacing, type } from '../../../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../../../theme/themed-styles'
import { useMobileTranslation } from '../../../../i18n/use-mobile-translation'
import { openExternalLink } from '../../../../platform/external-links/external-link'
import { useKeyboardOcclusion } from '../../../../platform/keyboard/keyboard-occlusion'
import { isResolvableComment } from './pr-comment-actions'
import { MobileStateView } from '../../../../components/feedback/MobileStateView'
import { PrMarkdown } from '../PrMarkdown'
import { PRCommentComposer } from './PRCommentComposer'
import { useOwnPostInView } from './use-own-post-in-view'
import { PrCommentAvatar } from './PrCommentAvatar'
import { NavBarButton } from '../../../../components/nav-bar/NavBarButton'
import { PrThreadCode } from './PrThreadCode'
import {
  PR_COMMENT_AVATAR,
  PR_COMMENT_INDENT,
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
  const styles = useThemedStyles(stylesSheet)
  const t = useMobileTranslation()
  const keyboardHeight = useKeyboardOcclusion()
  const replies = thread?.kind === 'thread' ? thread.replies : []
  const messages = thread ? [getPRCommentGroupRoot(thread), ...replies] : []
  const messageIds = messages.map(({ id }) => String(id))
  const { scrollRef, send, onLastLayout } = useOwnPostInView(messageIds, messageIds.at(-1))
  if (!thread) {
    return (
      <ScreenFrame
        title={t('pullRequest.screens.thread', 'Thread')}
        onBack={onBack}
        backLabel={backLabel ?? t('pullRequest.screens.backToComments', 'Back to comments')}
      >
        <MobileStateView
          title={t(
            'pullRequest.screens.threadGone',
            'This thread is no longer on the pull request.'
          )}
        />
      </ScreenFrame>
    )
  }
  const root = getPRCommentGroupRoot(thread)
  const hunk = root.side === 'LEFT' ? root.originalDiffHunk : root.diffHunk
  const location = prCommentLocation(root)
  const filePath = root.path
  const canResolve = actions !== undefined && isResolvableComment(root)
  const resolveBusy = Boolean(canResolve && root.threadId && actions.isResolveBusy(root.threadId))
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
          <NavBarButton
            icon={resolveBusy ? ResolvingIcon : CircleCheck}
            active={root.isResolved === true}
            accessibilityLabel={
              root.isResolved
                ? t('pullRequest.commentCard.unresolve', 'Unresolve')
                : t('pullRequest.commentCard.resolve', 'Resolve')
            }
            onPress={() => void actions.toggleResolve(root)}
            disabled={resolveBusy}
            busy={resolveBusy}
          />
        ) : undefined
      }
      footer={
        actions && actions.provider !== 'gitlab' && thread.kind === 'thread' ? (
          <View
            style={[
              styles.composerBar,
              keyboardHeight > 0
                ? { marginBottom: keyboardHeight, paddingBottom: spacing.sm }
                : { paddingBottom: Math.max(bottomInset, spacing.md) }
            ]}
          >
            <PRCommentComposer
              placeholder={t('pullRequest.screens.replyPlaceholder', 'Reply…')}
              submitLabel={t('pullRequest.commentCard.reply', 'Reply')}
              submitting={actions.isReplyBusy(root.id)}
              draftKey={actions.draftKey(root.id)}
              onSubmit={(body) => send(() => actions.reply(root, body))}
              autoFocus={focusReply}
              inline
            />
          </View>
        ) : null
      }
    >
      <ScrollView
        ref={scrollRef}
        contentContainerStyle={styles.content}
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
        {hunk && root.line ? (
          <PrThreadCode lines={threadDiffLines(hunk, root.line, root.startLine, root.side)} />
        ) : null}
        {messages.map((comment) => (
          <View
            key={comment.id}
            style={styles.message}
            onLayout={comment === messages.at(-1) ? onLastLayout : undefined}
          >
            <View style={styles.head}>
              <PrCommentAvatar login={comment.author} size={PR_COMMENT_AVATAR} />
              <View style={styles.byline}>
                <Text style={styles.author} numberOfLines={1}>
                  {prCommentAuthorName(comment.author)}
                </Text>
                <Text style={styles.time} numberOfLines={1}>
                  {commentRelativeTime(comment.createdAt, now, t)}
                </Text>
              </View>
            </View>
            <View style={styles.body}>
              <PrMarkdown content={comment.body} url={comment.url} />
            </View>
          </View>
        ))}
        {error ? <Text style={styles.error}>{error}</Text> : null}
      </ScrollView>
    </ScreenFrame>
  )
}

function ResolvingIcon({ color }: { color?: string }) {
  return <ActivityIndicator size="small" color={color} />
}

const stylesSheet = themedStyleSheet((colors) => ({
  content: { paddingHorizontal: spacing.lg, paddingTop: spacing.sm, gap: spacing.lg },
  message: { gap: spacing.xs },
  head: { flexDirection: 'row', alignItems: 'center', gap: spacing.md },
  byline: {
    flex: 1,
    minWidth: 0,
    flexDirection: 'row',
    alignItems: 'baseline',
    gap: spacing.xsm
  },
  author: { ...type.rowTitle, fontWeight: '500', color: colors.textPrimary, flexShrink: 1 },
  time: { ...type.meta, color: colors.textMuted, flexShrink: 0 },
  body: { marginLeft: PR_COMMENT_INDENT },
  error: { ...type.footnote, color: colors.statusRed },
  composerBar: {
    paddingHorizontal: spacing.lg,
    paddingTop: spacing.sm,
    backgroundColor: colors.bgBase
  }
}))
