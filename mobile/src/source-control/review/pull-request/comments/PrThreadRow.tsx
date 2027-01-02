import { useMemo, useRef, useState } from 'react'
import {
  ActivityIndicator,
  Pressable,
  StyleSheet,
  Text,
  View,
  type HostInstance
} from 'react-native'
import { ExternalLink, MoreHorizontal, Pencil, Trash2 } from 'lucide-react-native'
import type { PRComment } from '#shared/github/comments/comment-types'
import {
  getPRCommentGroupRoot,
  type PRCommentGroup
} from '#shared/source-control/review-comments/pr-comment-groups'
import { isBotPRComment } from '#shared/source-control/review-comments/pr-comment-audience'
import { pressedStyle, spacing, type, type MobilePalette } from '../../../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../../../theme/themed-styles'
import { useMobileColors } from '../../../../theme/use-mobile-color-scheme'
import { useMobileTranslation } from '../../../../i18n/use-mobile-translation'
import { openExternalLink } from '../../../../platform/external-links/external-link'
import {
  canEditComment,
  isResolvableComment,
  prCommentAuthorName,
  prCommentLocation
} from './pr-comment-actions'
import { ConfirmModal } from '../../../../components/sheets/ConfirmModal'
import { PullDownMenu } from '../../../../components/nav-bar/PullDownMenu'
import { LIST_ROW_PADDING } from '../../../../components/list/ListGroup'
import type { ActionSheetAction } from '../../../../components/sheets/ActionSheetModal'
import { PRCommentComposer } from './PRCommentComposer'
import { PrCommentAvatar } from './PrCommentAvatar'
import { PrHiddenCommentReason } from './PrHiddenCommentReason'
import { PrTextLink } from '../PrTextLink'
import { PrMarkdown } from '../PrMarkdown'
import { commentRelativeTime } from './pr-comment-relative-time'
import { prCommentSeverity, type PrCommentSeverity } from './pr-comment-severity'
import { prCommentPreview, type PrCommentPreview } from './pr-comment-preview'
import type { PendingPrPost } from './use-pending-pr-posts'

export { prCommentAuthorName, prCommentLocation }

type PRCommentRepoSlug = { owner: string; repo: string; host?: string }

// Stable hook callbacks, so a row re-renders only when its own thread changes.
export type PrThreadActions = {
  provider?: 'github' | 'gitlab'
  reply: (comment: PRComment, body: string) => Promise<boolean>
  toggleResolve: (comment: PRComment) => Promise<boolean>
  editComment: (commentId: number, body: string) => Promise<boolean>
  deleteComment: (commentId: number) => Promise<boolean>
  isReplyBusy: (commentId: number) => boolean
  isResolveBusy: (threadId: string) => boolean
  isEditBusy: (commentId: number) => boolean
  isDeleteBusy: (commentId: number) => boolean
  // Where a reply to a comment, or an edit of it, waits until it is posted.
  draftKey: (commentId: number, edit?: 'edit') => string | null
  // The person's own new comments and replies, oldest first.
  postedIds: readonly number[]
  pendingPosts: readonly PendingPrPost[]
  // Repo slug for the slug-addressed edit/delete RPCs; gates the affordances when absent.
  prRepo: PRCommentRepoSlug | null
}

export type PrAskToFix = { label: string; onPress: () => void; busy: boolean; disabled: boolean }

export const PR_COMMENT_AVATAR = 32
export const PR_COMMENT_INDENT = PR_COMMENT_AVATAR + spacing.md
/** Where a comment's text starts on the page, and where the hairline under it starts. */
const PR_COMMENT_TEXT_INSET = LIST_ROW_PADDING + PR_COMMENT_INDENT
/** A touch target's real size; small controls reach it with negative margins, as pages ignore hitSlop. */
export const PR_TOUCH_TARGET = 44
const MORE_ICON = 18
const BODY_LINES = 3
const NO_PREVIEW: PrCommentPreview = { text: '', wordless: null }
// Draws a text action at its line's height while its touch box is 44 tall.
const LINK_OVERHANG = -(PR_TOUCH_TARGET - type.buttonCompact.lineHeight) / 2

// One thread as a list row: who and when, where, three lines of what they said, the latest reply, then text actions.
export function PrThreadRow({
  group,
  actions,
  botAuthorOverrides,
  now,
  onOpenFile,
  onOpenThread,
  askToFix,
  atLine = false,
  timeLabel
}: {
  group: PRCommentGroup
  actions?: PrThreadActions
  botAuthorOverrides: ReadonlySet<string>
  now: number
  onOpenFile?: (filePath: string) => void
  /** Opens the comment's page; `true` focuses its reply box, which only threads have. */
  onOpenThread?: (focusReply: boolean) => void
  /** Bot findings offer the same agent launch as desktop's Resolve comments with AI. */
  askToFix?: PrAskToFix
  /** Drawn under its own line in the diff: no file line (it would repeat the line), and the full comment. */
  atLine?: boolean
  /** In place of the comment's age, e.g. "Sending…". */
  timeLabel?: string
}) {
  const styles = useThemedStyles(stylesSheet)
  const colors = useMobileColors()
  const t = useMobileTranslation()
  const [editing, setEditing] = useState(false)
  const [confirmDelete, setConfirmDelete] = useState(false)
  const [menuOpen, setMenuOpen] = useState(false)
  const menuRef = useRef<HostInstance>(null)
  const root = getPRCommentGroupRoot(group)
  const replies = group.kind === 'thread' ? group.replies : []
  const lastReply = replies.at(-1)
  const bot = isBotPRComment(root, botAuthorOverrides)
  const severity = bot ? prCommentSeverity(root.body) : null
  const location = atLine ? null : prCommentLocation(root)
  const filePath = root.path
  const canResolve = actions !== undefined && isResolvableComment(root)
  const resolveBusy = Boolean(canResolve && root.threadId && actions.isResolveBusy(root.threadId))
  const isGitLab = actions?.provider === 'gitlab'
  const canMutate =
    !isGitLab &&
    actions !== undefined &&
    group.kind === 'standalone' &&
    canEditComment(root, actions.prRepo)
  const openThread = onOpenThread && !editing ? () => onOpenThread(false) : undefined
  const ask =
    askToFix && bot && group.kind === 'thread' && root.isResolved !== true ? askToFix : null
  const primaryLink =
    onOpenThread && !editing
      ? !isGitLab && actions !== undefined && group.kind === 'thread'
        ? { label: t('pullRequest.commentCard.reply', 'Reply'), onPress: () => onOpenThread(true) }
        : { label: t('common.open', 'Open'), onPress: () => onOpenThread(false) }
      : null
  const rootPreview = useMemo(
    () => (atLine ? NO_PREVIEW : prCommentPreview(root.body, severity !== null)),
    [atLine, root.body, severity]
  )
  const lastReplyBody = lastReply?.body ?? ''
  const lastReplyPreview = useMemo(() => prCommentPreview(lastReplyBody), [lastReplyBody])
  // A comment that is only a suggestion, code or an image still says what it holds.
  const shown = ({ text, wordless }: PrCommentPreview): string =>
    wordless === 'suggestion'
      ? t('pullRequest.screens.previewSuggestion', 'Suggested change')
      : wordless === 'other'
        ? t('pullRequest.screens.previewNoText', 'Code or images only')
        : text
  const preview = shown(rootPreview)
  const replyPreview = shown(lastReplyPreview)
  const openOnWebLabel = isGitLab
    ? t('pullRequest.menu.openOnGitLab', 'Open on GitLab')
    : t('pullRequest.screens.openOnGitHub', 'Open on GitHub')
  const menuGroups: ActionSheetAction[][] = [
    root.url
      ? [{ label: openOnWebLabel, icon: ExternalLink, onPress: () => openExternalLink(root.url) }]
      : [],
    canMutate
      ? [
          {
            label: t('common.edit', 'Edit'),
            icon: Pencil,
            closeBeforePress: true,
            onPress: () => setEditing(true)
          },
          {
            label: t('common.delete', 'Delete'),
            icon: Trash2,
            destructive: true,
            closeBeforePress: true,
            loading: actions.isDeleteBusy(root.id),
            onPress: () => setConfirmDelete(true)
          }
        ]
      : []
  ].filter((items) => items.length > 0)
  const showLinks = !editing && Boolean(primaryLink || canResolve || ask)
  const content = (
    <>
      <PrCommentAvatar login={root.author} size={PR_COMMENT_AVATAR} />
      <View style={styles.main}>
        <View style={styles.head}>
          {/* The time on the name's baseline; a long name gives way first. */}
          <View style={styles.byline}>
            <Text style={styles.author} numberOfLines={1}>
              {prCommentAuthorName(root.author)}
            </Text>
            <Text style={styles.time} numberOfLines={1}>
              {timeLabel ?? commentRelativeTime(root.createdAt, now, t)}
            </Text>
          </View>
          {severity ? <SeverityWord severity={severity} /> : null}
          {canMutate && actions.isDeleteBusy(root.id) ? (
            <ActivityIndicator size="small" color={colors.textSecondary} />
          ) : null}
          {menuGroups.length > 0 ? (
            <Pressable
              ref={menuRef}
              onPress={() => setMenuOpen(true)}
              style={({ pressed }) => [styles.more, pressed && pressedStyle]}
              accessibilityRole="button"
              accessibilityLabel={t('pullRequest.screens.commentActions', 'More for this comment')}
            >
              <MoreHorizontal size={MORE_ICON} color={colors.textSecondary} strokeWidth={2.2} />
            </Pressable>
          ) : null}
        </View>
        <PrHiddenCommentReason comment={root} />
        {location ? (
          <PrCommentFileLink
            location={location}
            onPress={filePath && onOpenFile ? () => onOpenFile(filePath) : openThread}
          />
        ) : null}
        {editing && actions ? (
          <View style={styles.editor}>
            <PRCommentComposer
              placeholder={t('pullRequest.commentCard.editPlaceholder', 'Edit comment…')}
              submitLabel={t('common.save', 'Save')}
              submitting={actions.isEditBusy(root.id)}
              initialBody={root.body}
              draftKey={actions.draftKey(root.id, 'edit')}
              onSubmit={async (body) => {
                const ok = await actions.editComment(root.id, body)
                if (ok) {
                  setEditing(false)
                }
                return ok
              }}
              onCancel={() => setEditing(false)}
              autoFocus
            />
          </View>
        ) : atLine ? (
          <View style={styles.markdown}>
            <PrMarkdown content={root.body} imageUrls={root.bodyImageUrls} url={root.url} compact />
          </View>
        ) : preview ? (
          <Text style={styles.body} numberOfLines={BODY_LINES}>
            {preview}
          </Text>
        ) : null}
        {lastReply ? (
          <Text style={styles.reply} numberOfLines={1}>
            <Text style={styles.replyAuthor}>{prCommentAuthorName(lastReply.author)}</Text>{' '}
            {replies.length > 1
              ? t('pullRequest.screens.replyAndMore', '{{body}} (+{{count}} more)', {
                  body: replyPreview,
                  count: replies.length - 1
                })
              : replyPreview}
          </Text>
        ) : null}
        {showLinks ? (
          <View style={styles.links}>
            {primaryLink ? (
              <PrTextLink
                label={primaryLink.label}
                onPress={primaryLink.onPress}
                style={styles.linkTarget}
              />
            ) : null}
            {canResolve ? (
              <PrTextLink
                label={
                  root.isResolved
                    ? t('pullRequest.commentCard.unresolve', 'Unresolve')
                    : t('pullRequest.commentCard.resolve', 'Resolve')
                }
                onPress={() => void actions.toggleResolve(root)}
                busy={resolveBusy}
                style={styles.linkTarget}
              />
            ) : null}
            {ask ? (
              <PrTextLink
                label={ask.label}
                onPress={ask.onPress}
                busy={ask.busy}
                disabled={ask.disabled}
                style={styles.linkTarget}
              />
            ) : null}
          </View>
        ) : null}
      </View>
      <View style={[styles.hairline, atLine && styles.hairlineFull]} />
    </>
  )
  return (
    <>
      {/* Touch only: accessible={false} keeps links and ⋯ reachable in VoiceOver; Reply or Open drills in. */}
      {openThread ? (
        <Pressable
          accessible={false}
          tabIndex={-1}
          style={({ pressed }) => [styles.row, pressed && styles.rowPressed]}
          onPress={openThread}
        >
          {content}
        </Pressable>
      ) : (
        <View style={styles.row}>{content}</View>
      )}
      {/* Siblings of the row, so a tap on a closing menu cannot bubble into it and open the thread. */}
      {menuGroups.length > 0 ? (
        <PullDownMenu
          visible={menuOpen}
          anchorRef={menuRef}
          groups={menuGroups}
          onClose={() => setMenuOpen(false)}
        />
      ) : null}
      {canMutate ? (
        <ConfirmModal
          visible={confirmDelete}
          title={t('common.delete', 'Delete')}
          message={t(
            'pullRequest.commentCard.deleteConfirmMessage',
            'This permanently deletes the comment on GitHub.'
          )}
          confirmLabel={t('common.delete', 'Delete')}
          destructive
          onConfirm={() => void actions.deleteComment(root.id)}
          onCancel={() => setConfirmDelete(false)}
        />
      ) : null}
    </>
  )
}

/** "MobileFileExplorerScreen.tsx:142" as a row's subtitle; it opens the file when it can. */
export function PrCommentFileLink({
  location,
  onPress
}: {
  location: string
  onPress?: () => void
}) {
  const styles = useThemedStyles(stylesSheet)
  return (
    <Pressable
      onPress={onPress}
      disabled={!onPress}
      accessibilityRole={onPress ? 'link' : undefined}
      style={({ pressed }) => [styles.file, pressed && pressedStyle]}
    >
      <Text style={styles.fileText} numberOfLines={1}>
        {location}
      </Text>
    </Pressable>
  )
}

function severityColor(severity: PrCommentSeverity, colors: MobilePalette): string {
  return severity === 'critical'
    ? colors.statusRed
    : severity === 'major'
      ? colors.statusAmberText
      : colors.textSecondary
}

function SeverityWord({ severity }: { severity: PrCommentSeverity }) {
  const styles = useThemedStyles(stylesSheet)
  const colors = useMobileColors()
  const t = useMobileTranslation()
  const label = {
    critical: t('pullRequest.screens.severityCritical', 'Critical'),
    major: t('pullRequest.screens.severityMajor', 'Major'),
    minor: t('pullRequest.screens.severityMinor', 'Minor'),
    trivial: t('pullRequest.screens.severityTrivial', 'Trivial')
  }[severity]
  return (
    <Text style={[styles.severity, { color: severityColor(severity, colors) }]} numberOfLines={1}>
      {label}
    </Text>
  )
}

const stylesSheet = themedStyleSheet((colors) => ({
  row: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: spacing.md,
    paddingHorizontal: LIST_ROW_PADDING,
    paddingVertical: spacing.md
  },
  rowPressed: { backgroundColor: colors.translucentFill },
  // Under the text, as a list's hairlines are; under a diff line it spans the code's width.
  hairline: {
    position: 'absolute',
    left: PR_COMMENT_TEXT_INSET,
    right: spacing.lg,
    bottom: 0,
    height: StyleSheet.hairlineWidth,
    backgroundColor: colors.separator
  },
  hairlineFull: { left: 0 },
  main: { flex: 1, minWidth: 0 },
  head: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
  byline: {
    flex: 1,
    minWidth: 0,
    flexDirection: 'row',
    alignItems: 'baseline',
    gap: spacing.xsm
  },
  author: { ...type.rowTitle, fontWeight: '500', color: colors.textPrimary, flexShrink: 1 },
  time: { ...type.meta, color: colors.textMuted, flexShrink: 0 },
  severity: { ...type.badge, flexShrink: 0 },
  // A real 44 pt box whose glyph sits on the content edge; it doesn't add to the line's height.
  more: {
    width: PR_TOUCH_TARGET,
    height: PR_TOUCH_TARGET,
    marginVertical: -(PR_TOUCH_TARGET - type.rowTitle.lineHeight) / 2,
    marginRight: -(PR_TOUCH_TARGET - MORE_ICON) / 2,
    alignItems: 'center',
    justifyContent: 'center'
  },
  file: { alignSelf: 'flex-start', maxWidth: '100%' },
  fileText: { ...type.rowSubtitle, color: colors.textSecondary },
  body: { ...type.body, color: colors.textPrimary, marginTop: spacing.xs },
  markdown: { marginTop: spacing.xs },
  editor: { marginTop: spacing.sm },
  reply: { ...type.rowSubtitle, color: colors.textSecondary, marginTop: spacing.xsm },
  replyAuthor: { fontWeight: '500', color: colors.textPrimary },
  links: { flexDirection: 'row', alignItems: 'center', gap: spacing.lgx, marginTop: spacing.xsm },
  linkTarget: { minHeight: PR_TOUCH_TARGET, marginVertical: LINK_OVERHANG }
}))
