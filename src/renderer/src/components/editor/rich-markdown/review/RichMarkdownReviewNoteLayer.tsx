import {
  diffCommentOwnerKey,
  type DiffCommentOwner
} from '@/store/slices/diff-comments/diff-comment-owner'
import { Check, Copy } from 'lucide-react'
import type { DiffComment } from '../../../../../../shared/file-review/diff-comment-types'
import { DiffCommentCard } from '../../../diff-comments/DiffCommentCard'
import { NotesSendMenu } from '../../review-note-delivery/NotesSendMenu'
import {
  formatMarkdownReviewNotes,
  getMarkdownReviewCardQuote,
  type MarkdownReviewNote
} from '@/lib/editor/markdown/review-notes/markdown-review-notes'
import type { RichMarkdownReviewNotePosition } from './rich-markdown-review-note-layout'
import { useTranslate } from '@/i18n/use-translate'

function isRichMarkdownReviewNoteNavigationClick(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) {
    return false
  }
  return !target.closest('button,input,textarea,select,a,[contenteditable="true"]')
}

type RichMarkdownReviewNoteLayerProps = {
  positions: RichMarkdownReviewNotePosition[]
  activeCommentId: string | null
  attentionCommentId: string | null
  copiedCommentId: string | null
  markdownReviewContent: string
  owner: DiffCommentOwner | null
  worktreeId: string
  filePath: string
  onCopyNote: (note: MarkdownReviewNote) => void
  onScrollSourceIntoView: (comment: DiffComment) => void
  onDeleteComment: (commentId: string) => void
  onSubmitEdit: (commentId: string, body: string) => Promise<boolean>
  onContentResize: () => void
  onDelivered: (notes: readonly MarkdownReviewNote[]) => void
}

export function RichMarkdownReviewNoteLayer({
  positions,
  activeCommentId,
  attentionCommentId,
  copiedCommentId,
  markdownReviewContent,
  owner,
  worktreeId,
  filePath,
  onCopyNote,
  onScrollSourceIntoView,
  onDeleteComment,
  onSubmitEdit,
  onContentResize,
  onDelivered
}: RichMarkdownReviewNoteLayerProps): React.JSX.Element {
  const t = useTranslate()
  return (
    <div
      className="rich-markdown-review-note-layer"
      aria-label={t(
        'auto.components.editor.RichMarkdownReviewNoteLayer.3ababd949d',
        'Review notes'
      )}
    >
      {positions.map(({ comment, top }) => (
        <div
          key={`${owner ? diffCommentOwnerKey(owner) : ''}:${comment.id}`}
          data-rich-markdown-review-note-id={comment.id}
          className={`rich-markdown-review-note-card ${
            activeCommentId === comment.id ? 'is-active' : ''
          } ${attentionCommentId === comment.id ? 'is-attention' : ''}`.trim()}
          style={{ top }}
          onMouseDown={(event) => event.stopPropagation()}
          onClick={(event) => {
            if (!isRichMarkdownReviewNoteNavigationClick(event.target)) {
              return
            }
            onScrollSourceIntoView(comment)
          }}
        >
          <DiffCommentCard
            editKey={`${owner ? diffCommentOwnerKey(owner) : ''}:${comment.id}`}
            lineNumber={comment.lineNumber}
            startLine={comment.startLine}
            label={null}
            quote={getMarkdownReviewCardQuote(markdownReviewContent, comment)}
            body={comment.body}
            sentAt={comment.sentAt}
            onDelete={() => onDeleteComment(comment.id)}
            onSubmitEdit={(body) => onSubmitEdit(comment.id, body)}
            onContentResize={onContentResize}
            headerActions={
              <>
                <button
                  type="button"
                  className="rich-markdown-review-note-action"
                  title={
                    copiedCommentId === comment.id
                      ? t(
                          'auto.components.editor.RichMarkdownReviewNoteLayer.117432e2c6',
                          'Copied note'
                        )
                      : t(
                          'auto.components.editor.RichMarkdownReviewNoteLayer.9cde7ad994',
                          'Copy note for agent'
                        )
                  }
                  aria-label={
                    copiedCommentId === comment.id
                      ? t(
                          'auto.components.editor.RichMarkdownReviewNoteLayer.117432e2c6',
                          'Copied note'
                        )
                      : t(
                          'auto.components.editor.RichMarkdownReviewNoteLayer.9cde7ad994',
                          'Copy note for agent'
                        )
                  }
                  onMouseDown={(event) => event.stopPropagation()}
                  onClick={(event) => {
                    event.preventDefault()
                    event.stopPropagation()
                    onCopyNote(comment as MarkdownReviewNote)
                  }}
                >
                  {copiedCommentId === comment.id ? (
                    <Check className="size-3.5" />
                  ) : (
                    <Copy className="size-3.5" />
                  )}
                </button>
                <NotesSendMenu
                  owner={owner}
                  worktreeId={worktreeId}
                  groupId={worktreeId}
                  modeIdParts={['markdown-notes', worktreeId, filePath, 'note', comment.id]}
                  scopes={[
                    {
                      id: 'note',
                      label: t(
                        'auto.components.editor.RichMarkdownReviewNoteLayer.f3ef92952b',
                        'This note'
                      ),
                      notes: comment.sentAt ? [] : [comment as MarkdownReviewNote],
                      formatPrompt: (notes, includeExcerpts) =>
                        formatMarkdownReviewNotes(notes, markdownReviewContent, includeExcerpts)
                    }
                  ]}
                  targetModeLabel={t('auto.components.editor.NotesSendMenu.thisNote', 'This note')}
                  triggerClassName="rich-markdown-review-note-action"
                  disabledTooltip={t(
                    'auto.components.editor.NotesSendMenu.noteAlreadySent',
                    'Note already sent'
                  )}
                  onDelivered={onDelivered}
                />
              </>
            }
          />
        </div>
      ))}
    </div>
  )
}
