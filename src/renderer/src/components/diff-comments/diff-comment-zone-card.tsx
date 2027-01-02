import type { GitHubImageIntake } from '@/components/github/use-github-image-uploads'
import {
  diffCommentEditKey,
  type DiffCommentOwner
} from '@/store/slices/diff-comments/diff-comment-owner'
import type { RefObject } from 'react'
import type { Root } from 'react-dom/client'
import { formatDiffComments } from '#shared/file-review/diff-comments-format'
import { TooltipProvider } from '@/components/ui/tooltip'
import { appStoreActions } from '@/store/actions'
import { DiffCommentCard } from './DiffCommentCard'
import { DiffCommentDraftCard } from './DiffCommentDraftCard'
import type { DecoratedDiffComment } from './decorated-diff-comment'
import {
  NotesSendMenu,
  type NotesSendMenuScope
} from '../editor/review-note-delivery/NotesSendMenu'
import { NotesViewTabContext } from '../editor/review-note-delivery/notes-placement-workspace'
import { translate } from '@/i18n/i18n'
import { TranslationScopeProvider } from '@/i18n/translation-scope-provider'

export type FormatCommentPrompt = (
  comment: DecoratedDiffComment,
  includeExcerpts: boolean
) => string

export function getRenderSignature(
  comment: DecoratedDiffComment,
  formatCommentPrompt?: FormatCommentPrompt
): string {
  return JSON.stringify({
    body: comment.body,
    sentAt: comment.sentAt ?? null,
    author: comment.author ?? null,
    authorAvatarUrl: comment.authorAvatarUrl ?? null,
    postedAt: comment.postedAt ?? null,
    url: comment.url ?? null,
    bodyImageUrls: comment.bodyImageUrls ?? null,
    canDelete: comment.canDelete ?? null,
    canEdit: comment.canEdit ?? null,
    // Track source edits even while excerpts are off. The picker may enable them before sending.
    sendPrompt: formatCommentPrompt ? formatCommentPrompt(comment, true) : null
  })
}

function getSingleCommentSendScopes(
  comment: DecoratedDiffComment,
  formatCommentPrompt?: FormatCommentPrompt
): NotesSendMenuScope<DecoratedDiffComment>[] {
  return [
    {
      id: 'note',
      label: translate(
        'auto.components.diff.comments.useDiffCommentDecorator.995fa28b50',
        'This note'
      ),
      notes: comment.sentAt ? [] : [comment],
      formatPrompt: (notes, includeExcerpts) =>
        formatCommentPrompt
          ? notes.map((note) => formatCommentPrompt(note, includeExcerpts)).join('\n\n')
          : formatDiffComments(notes, includeExcerpts)
    }
  ]
}

// Callbacks arrive as refs so the rendered props keep the decorator's identity semantics.
type DiffCommentZoneCardContext = {
  line: number
  owner: DiffCommentOwner | null
  worktreeId: string
  filePath: string
  activeGroupId: string
  viewTabId: string | null | undefined
  formatCommentPrompt?: FormatCommentPrompt
  resizeZone: (commentId: string) => void
  onDeleteCommentRef: RefObject<(commentId: string) => void>
  onUpdateCommentRef: RefObject<((commentId: string, body: string) => Promise<boolean>) | undefined>
}

export function renderDiffCommentZoneCard(
  root: Root,
  comment: DecoratedDiffComment,
  {
    line,
    owner,
    worktreeId,
    filePath,
    activeGroupId,
    viewTabId,
    formatCommentPrompt,
    resizeZone,
    onDeleteCommentRef,
    onUpdateCommentRef
  }: DiffCommentZoneCardContext
): void {
  root.render(
    // View zones are separate React roots outside the app root, so App.tsx context providers don't reach them.
    <TranslationScopeProvider>
      <TooltipProvider>
        <DiffCommentCard
          editKey={diffCommentEditKey(owner, comment.id)}
          lineNumber={line}
          startLine={
            comment.startLine === undefined
              ? undefined
              : comment.startLine + line - comment.lineNumber
          }
          body={comment.body}
          sentAt={comment.sentAt}
          author={comment.author}
          postedAt={comment.postedAt}
          url={comment.url}
          bodyImageUrls={comment.bodyImageUrls}
          onDelete={
            comment.canDelete === false ? undefined : () => onDeleteCommentRef.current(comment.id)
          }
          onSubmitEdit={
            onUpdateCommentRef.current && comment.canEdit !== false
              ? async (body) => {
                  const fn = onUpdateCommentRef.current
                  if (!fn) {
                    return false
                  }
                  return fn(comment.id, body)
                }
              : undefined
          }
          onContentResize={() => resizeZone(comment.id)}
          observeRenderedSize
          headerActions={
            worktreeId && comment.author === undefined ? (
              <NotesViewTabContext value={viewTabId}>
                <NotesSendMenu
                  owner={owner}
                  worktreeId={worktreeId}
                  groupId={activeGroupId}
                  modeIdParts={['diff-comment-note', worktreeId, filePath, comment.id]}
                  scopes={getSingleCommentSendScopes(comment, formatCommentPrompt)}
                  targetModeLabel={translate(
                    'auto.components.diff.comments.useDiffCommentDecorator.995fa28b50',
                    'This note'
                  )}
                  triggerClassName="orca-diff-comment-edit"
                  disabledTooltip={translate(
                    'auto.components.diff.comments.diffCommentZoneCard.noteAlreadySent',
                    'Note already sent'
                  )}
                  onDelivered={(notes) =>
                    void (owner && appStoreActions.clearDeliveredDiffComments(owner, notes))
                  }
                />
              </NotesViewTabContext>
            ) : null
          }
        />
      </TooltipProvider>
    </TranslationScopeProvider>
  )
}

type DiffCommentDraftCardContext = {
  imageUploadAddress?: GitHubImageIntake['address']
  placeholder?: string
  submitLabel?: string
  submittingLabel?: string
  initialBody?: string
  onBodyChange?: (body: string) => void
  resizeZone: () => void
  onCancel: () => void
  onSubmit: (body: string) => Promise<boolean>
}

export function renderDiffCommentDraftCard(
  root: Root,
  draft: { lineNumber: number; startLine?: number },
  {
    imageUploadAddress,
    placeholder,
    submitLabel,
    submittingLabel,
    initialBody,
    onBodyChange,
    resizeZone,
    onCancel,
    onSubmit
  }: DiffCommentDraftCardContext
): void {
  root.render(
    <TranslationScopeProvider>
      <TooltipProvider>
        <DiffCommentDraftCard
          imageUploadAddress={imageUploadAddress}
          lineNumber={draft.lineNumber}
          startLine={draft.startLine}
          placeholder={placeholder}
          submitLabel={submitLabel}
          submittingLabel={submittingLabel}
          initialBody={initialBody}
          onBodyChange={onBodyChange}
          onCancel={onCancel}
          onSubmit={onSubmit}
          onContentResize={resizeZone}
        />
      </TooltipProvider>
    </TranslationScopeProvider>
  )
}
