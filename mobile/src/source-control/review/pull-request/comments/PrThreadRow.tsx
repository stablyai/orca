import { useMemo, useRef, useState } from 'react'
import { StyleSheet, type HostInstance } from 'react-native'
import { ExternalLink, MoreHorizontal, Pencil, Trash2 } from 'lucide-react-native'
import type { PRComment } from '../../../../../../src/shared/github/comments/comment-types'
import {
  getPRCommentGroupRoot,
  type PRCommentGroup
} from '../../../../../../src/shared/source-control/review-comments/pr-comment-groups'
import { isBotPRComment } from '../../../../../../src/shared/source-control/review-comments/pr-comment-audience'
import { useMobileTranslation } from '../../../../i18n/use-mobile-translation'
import { openExternalLink } from '../../../../platform/external-links/external-link'
import { canEditComment, isResolvableComment } from './pr-comment-actions'
import { useReduceMotion } from '../../../../platform/accessibility/use-reduced-motion'
import { MotionSurface, Pressable, View } from '../../../../ui/primitives'
import { Text } from '../../../../ui/components/Text'
import { StatusBadge, type StatusTone } from '../../../../ui/components/Badge'
import { Dialog } from '../../../../ui/components/Dialog'
import { IconButton } from '../../../../ui/components/IconButton'
import { Menu } from '../../../../ui/components/Menu'
import { Spinner } from '../../../../ui/components/Progress'
import { pressFillStyle, pressScaleStyle } from '../../../../ui/press'
import { useUiColors } from '../../../../ui/theme/use-ui-colors'
import type { ActionSheetAction } from '../../../../components/sheets/ActionSheetModal'
import { PRCommentComposer } from './PRCommentComposer'
import { PrCommentAvatar } from './PrCommentAvatar'
import { PrTextLink } from '../PrTextLink'
import { PrMarkdown } from '../PrMarkdown'
import { commentRelativeTime } from './pr-comment-relative-time'
import { prCommentSeverity, type PrCommentSeverity } from './pr-comment-severity'
import { prCommentPreview, type PrCommentPreview } from './pr-comment-preview'

export type PRCommentRepoSlug = { owner: string; repo: string; host?: string }

// Stable hook callbacks, so a row re-renders only when its own thread changes.
export type PrThreadActions = {
  reply: (comment: PRComment, body: string) => Promise<boolean>
  toggleResolve: (comment: PRComment) => Promise<boolean>
  editComment: (commentId: number, body: string) => Promise<boolean>
  deleteComment: (commentId: number) => Promise<boolean>
  isReplyBusy: (commentId: number) => boolean
  isResolveBusy: (threadId: string) => boolean
  isEditBusy: (commentId: number) => boolean
  isDeleteBusy: (commentId: number) => boolean
  // Where a reply to a comment waits until it is posted.
  draftKey: (replyTo: number) => string | null
  // Repo slug for the slug-addressed edit/delete RPCs; gates the affordances when absent.
  prRepo: PRCommentRepoSlug | null
}

export type PrAskToFix = { label: string; onPress: () => void; busy: boolean; disabled: boolean }

export const PR_COMMENT_AVATAR = 32
// The avatar, then ListRow's 12 gap.
export const PR_COMMENT_INDENT = PR_COMMENT_AVATAR + 12
/** Where a comment's text starts on the page (after the 16 row inset), and where the hairline under it starts. */
export const PR_COMMENT_TEXT_INSET = 16 + PR_COMMENT_INDENT
const BODY_LINES = 3
const NO_PREVIEW: PrCommentPreview = { text: '', wordless: null }

export function prCommentLocation(comment: PRComment): string | null {
  if (!comment.path) {
    return null
  }
  const file = comment.path.split('/').pop() ?? comment.path
  return comment.line ? `${file}:${comment.line}` : file
}

// The severity word marks a bot, so "[bot]" would repeat it.
export function prCommentAuthorName(login: string): string {
  return login.replace(/\[bot\]$/i, '')
}

// One thread as a list row: who and when, where, three lines of what they said, the latest reply, then text actions.
export function PrThreadRow({
  group,
  actions,
  botAuthorOverrides,
  now,
  onOpenFile,
  onOpenThread,
  askToFix,
  atLine = false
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
}) {
  const colors = useUiColors()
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
  const resolveBusy = canResolve && root.threadId ? actions.isResolveBusy(root.threadId) : false
  const canMutate =
    actions !== undefined && group.kind === 'standalone' && canEditComment(root, actions.prRepo)
  // Every row opens its page, so a clamped comment can always be read in full; only threads take replies.
  const openThread = onOpenThread && !editing ? () => onOpenThread(false) : undefined
  const ask =
    askToFix && bot && group.kind === 'thread' && root.isResolved !== true ? askToFix : null
  const primaryLink =
    onOpenThread && !editing
      ? actions !== undefined && group.kind === 'thread'
        ? { label: t('pullRequest.commentCard.reply', 'Reply'), onPress: () => onOpenThread(true) }
        : { label: t('common.open', 'Open'), onPress: () => onOpenThread(false) }
      : null
  // Under its own line in a diff the comment reads in full; the clamp is for the Comments list.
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
  const menuGroups: ActionSheetAction[][] = [
    root.url
      ? [
          {
            label: t('pullRequest.screens.openOnGitHub', 'Open on GitHub'),
            icon: ExternalLink,
            onPress: () => openExternalLink(root.url)
          }
        ]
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
      <View className="min-w-0 flex-1">
        <View className="flex-row items-center gap-2">
          {/* The time on the name's baseline; a long name gives way first. */}
          <View className="min-w-0 flex-1 flex-row items-baseline gap-1.5">
            <Text variant="footnote" weight="semibold" numberOfLines={1} className="shrink">
              {prCommentAuthorName(root.author)}
            </Text>
            <Text variant="footnote" tone="muted" numberOfLines={1} className="shrink-0">
              {commentRelativeTime(root.createdAt, now, t)}
            </Text>
          </View>
          {severity ? <SeverityWord severity={severity} /> : null}
          {canMutate && actions.isDeleteBusy(root.id) ? <Spinner /> : null}
          {menuGroups.length > 0 ? (
            // The glyph sits on the content edge without growing the line; the menu anchors here.
            <View ref={menuRef} collapsable={false} className="-my-3 -mr-2.5">
              <IconButton
                icon={MoreHorizontal}
                onPress={() => setMenuOpen(true)}
                accessibilityLabel={t(
                  'pullRequest.screens.commentActions',
                  'More for this comment'
                )}
              />
            </View>
          ) : null}
        </View>
        {location ? (
          <PrCommentFileLink
            location={location}
            onPress={filePath && onOpenFile ? () => onOpenFile(filePath) : openThread}
          />
        ) : null}
        {editing && actions ? (
          <View className="pt-2">
            <PRCommentComposer
              placeholder={t('pullRequest.commentCard.editPlaceholder', 'Edit comment…')}
              submitLabel={t('common.save', 'Save')}
              submitting={actions.isEditBusy(root.id)}
              initialBody={root.body}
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
          <View className="pt-1">
            <PrMarkdown content={root.body} url={root.url} />
          </View>
        ) : preview ? (
          <Text variant="body" numberOfLines={BODY_LINES} className="pt-1">
            {preview}
          </Text>
        ) : null}
        {lastReply ? (
          <Text variant="subhead" tone="muted" numberOfLines={1} className="pt-2">
            <Text variant="subhead" weight="semibold">
              {prCommentAuthorName(lastReply.author)}
            </Text>{' '}
            {replies.length > 1
              ? t('pullRequest.screens.replyAndMore', '{{body}} (+{{count}} more)', {
                  body: replyPreview,
                  count: replies.length - 1
                })
              : replyPreview}
          </Text>
        ) : null}
        {showLinks ? (
          <View className="flex-row flex-wrap items-center gap-2 pt-2">
            {primaryLink ? (
              <PrTextLink label={primaryLink.label} onPress={primaryLink.onPress} />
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
              />
            ) : null}
            {ask ? (
              <PrTextLink
                label={ask.label}
                onPress={ask.onPress}
                busy={ask.busy}
                disabled={ask.disabled}
              />
            ) : null}
          </View>
        ) : null}
      </View>
      {/* Under the text, as a list's hairlines are; under a diff line it spans the code's width. */}
      <View
        pointerEvents="none"
        className="absolute right-0 bottom-0 bg-separator"
        style={{ left: atLine ? 0 : PR_COMMENT_TEXT_INSET, height: StyleSheet.hairlineWidth }}
      />
    </>
  )
  return (
    <>
      {/* Touch only: accessible={false} keeps links and ⋯ reachable in VoiceOver; Reply or Open drills in. */}
      {openThread ? (
        <Pressable accessible={false} tabIndex={-1} onPress={openThread}>
          {({ pressed }) => (
            <MotionSurface
              className={ROW_CLASS}
              style={pressFillStyle(pressed, colors.fillPressed)}
            >
              {content}
            </MotionSurface>
          )}
        </Pressable>
      ) : (
        <View className={ROW_CLASS}>{content}</View>
      )}
      {/* Siblings of the row, so a tap on a closing menu cannot bubble into it and open the thread. */}
      {menuGroups.length > 0 ? (
        <Menu
          visible={menuOpen}
          anchorRef={menuRef}
          groups={menuGroups}
          onClose={() => setMenuOpen(false)}
        />
      ) : null}
      {canMutate ? (
        <Dialog
          visible={confirmDelete}
          title={t('common.delete', 'Delete')}
          message={t(
            'pullRequest.commentCard.deleteConfirmMessage',
            'This permanently deletes the comment on GitHub.'
          )}
          cancelLabel={t('common.cancel', 'Cancel')}
          confirmLabel={t('common.delete', 'Delete')}
          destructive
          onConfirm={() => void actions.deleteComment(root.id)}
          onClose={() => setConfirmDelete(false)}
        />
      ) : null}
    </>
  )
}

// ListRow's 16 inset and 12 gap, 12 above and below.
const ROW_CLASS = 'flex-row items-start gap-3 px-4 py-3'

/** "MobileFileExplorerScreen.tsx:142" as a row's subtitle; it opens the file when it can. */
export function PrCommentFileLink({
  location,
  onPress
}: {
  location: string
  onPress?: () => void
}) {
  const reduceMotion = useReduceMotion()
  return (
    <Pressable
      onPress={onPress}
      disabled={!onPress}
      accessibilityRole={onPress ? 'link' : undefined}
      className="max-w-full self-start"
    >
      {({ pressed }) => (
        <MotionSurface style={pressScaleStyle(pressed && onPress !== undefined, reduceMotion)}>
          <Text variant="subhead" tone="muted" numberOfLines={1}>
            {location}
          </Text>
        </MotionSurface>
      )}
    </Pressable>
  )
}

// Paper's Badge tones for a review bot's severity word.
const SEVERITY_TONE: Record<PrCommentSeverity, StatusTone> = {
  critical: 'danger',
  major: 'warning',
  minor: 'neutral',
  trivial: 'neutral'
}

function SeverityWord({ severity }: { severity: PrCommentSeverity }) {
  const t = useMobileTranslation()
  const label = {
    critical: t('pullRequest.screens.severityCritical', 'Critical'),
    major: t('pullRequest.screens.severityMajor', 'Major'),
    minor: t('pullRequest.screens.severityMinor', 'Minor'),
    trivial: t('pullRequest.screens.severityTrivial', 'Trivial')
  }[severity]
  return <StatusBadge label={label} tone={SEVERITY_TONE[severity]} className="shrink-0" />
}
