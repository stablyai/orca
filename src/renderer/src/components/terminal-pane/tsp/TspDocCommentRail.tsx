// The margin beside a TSP `doc`: its comments in document order, a note being written, and their edit/delete controls.
import { useState } from 'react'
import { Pencil, Trash2 } from 'lucide-react'
import { cn } from '@/lib/class-names'
import { Button } from '@/components/ui/button'
import { Textarea } from '@/components/ui/textarea'
import { useTranslate } from '@/i18n/use-translate'
import type { TspDocComment } from './tsp-doc-comments'

/** A note field: Enter submits, Shift+Enter breaks the line, Esc cancels. */
function TspDocNoteField({
  initial,
  submitLabel,
  allowEmpty,
  onSubmit,
  onCancel
}: {
  initial: string
  submitLabel: string
  /** An emptied existing note deletes its comment. */
  allowEmpty: boolean
  onSubmit: (note: string) => void
  onCancel: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const [note, setNote] = useState(initial)
  const submittable = allowEmpty || note.trim() !== ''
  return (
    <div className="flex flex-col gap-1.5">
      <Textarea
        autoFocus
        aria-label={t('components.terminal-pane.tsp.doc.comment', 'Comment')}
        placeholder={t('components.terminal-pane.tsp.doc.addComment', 'Add a comment…')}
        value={note}
        className="min-h-14 resize-none [field-sizing:content]"
        onFocus={(event) => event.currentTarget.setSelectionRange(note.length, note.length)}
        onChange={(event) => setNote(event.target.value)}
        onKeyDown={(event) => {
          // Keys typed here are the note's alone; none may reach the pane's other handlers.
          event.stopPropagation()
          if (event.key === 'Escape') {
            event.preventDefault()
            onCancel()
          } else if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
            event.preventDefault()
            if (submittable) {
              onSubmit(note.trim())
            }
          }
        }}
      />
      <div className="flex justify-end gap-1.5">
        <Button size="xs" variant="ghost" onClick={onCancel}>
          {t('components.terminal-pane.tsp.doc.cancel', 'Cancel')}
        </Button>
        <Button size="xs" disabled={!submittable} onClick={() => onSubmit(note.trim())}>
          {submitLabel}
        </Button>
      </div>
    </div>
  )
}

function QuoteExcerpt({ quote, missing }: { quote: string; missing: boolean }): React.JSX.Element {
  const t = useTranslate()
  return (
    <div
      className={cn(
        'line-clamp-2 border-l-2 border-annotation-highlight pl-2 text-xs text-muted-foreground',
        missing && 'line-through'
      )}
      title={
        missing
          ? t(
              'components.terminal-pane.tsp.doc.quoteMissing',
              'This text is no longer in the document'
            )
          : undefined
      }
    >
      {quote}
    </div>
  )
}

function TspDocCommentCard({
  comment,
  active,
  editable,
  onHover,
  onReveal,
  onSave,
  onDelete
}: {
  comment: TspDocComment
  active: boolean
  editable: boolean
  onHover: (id: string | undefined) => void
  onReveal: (comment: TspDocComment) => void
  onSave: (id: string, note: string) => void
  onDelete: (id: string) => void
}): React.JSX.Element {
  const t = useTranslate()
  const [editing, setEditing] = useState(false)
  return (
    <div
      data-tsp-doc-comment={comment.id}
      className={cn(
        'group/comment relative flex flex-col gap-1.5 rounded-md border p-2 transition-colors',
        active ? 'border-annotation-highlight' : 'border-border'
      )}
      onMouseEnter={() => onHover(comment.id)}
      onMouseLeave={() => onHover(undefined)}
    >
      <button
        type="button"
        className="cursor-pointer text-left"
        aria-label={t('components.terminal-pane.tsp.doc.showQuote', 'Show the commented text')}
        onClick={() => onReveal(comment)}
      >
        <QuoteExcerpt quote={comment.quote} missing={comment.at < 0} />
      </button>
      {editing ? (
        <TspDocNoteField
          initial={comment.note}
          submitLabel={t('components.terminal-pane.tsp.doc.save', 'Save')}
          allowEmpty
          onCancel={() => setEditing(false)}
          onSubmit={(note) => {
            setEditing(false)
            if (note !== comment.note) {
              onSave(comment.id, note)
            }
          }}
        />
      ) : (
        <>
          <p className="text-sm whitespace-pre-wrap text-foreground [overflow-wrap:anywhere]">
            {comment.note}
          </p>
          {editable ? (
            <div className="absolute top-1 right-1 flex rounded-md bg-popover opacity-0 shadow-xs transition-opacity group-hover/comment:opacity-100 group-focus-within/comment:opacity-100">
              <Button
                size="icon-xs"
                variant="ghost"
                aria-label={t('components.terminal-pane.tsp.doc.editComment', 'Edit comment')}
                onClick={() => setEditing(true)}
              >
                <Pencil />
              </Button>
              <Button
                size="icon-xs"
                variant="ghost"
                aria-label={t('components.terminal-pane.tsp.doc.deleteComment', 'Delete comment')}
                onClick={() => onDelete(comment.id)}
              >
                <Trash2 />
              </Button>
            </div>
          ) : null}
        </>
      )}
    </div>
  )
}

export function TspDocCommentRail({
  comments,
  draftQuote,
  activeId,
  editable,
  onHover,
  onReveal,
  onCreate,
  onCancelDraft,
  onSave,
  onDelete
}: {
  comments: readonly TspDocComment[]
  /** The quote of a comment being written, if one is. */
  draftQuote: string | undefined
  activeId: string | undefined
  editable: boolean
  onHover: (id: string | undefined) => void
  onReveal: (comment: TspDocComment) => void
  onCreate: (note: string) => void
  onCancelDraft: () => void
  onSave: (id: string, note: string) => void
  onDelete: (id: string) => void
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <aside
      aria-label={t('components.terminal-pane.tsp.doc.comments', 'Comments')}
      className="flex w-64 shrink-0 flex-col gap-2"
    >
      {draftQuote !== undefined ? (
        <div
          data-tsp-doc-comment-draft=""
          className="flex flex-col gap-1.5 rounded-md border border-annotation-highlight p-2"
        >
          <QuoteExcerpt quote={draftQuote} missing={false} />
          <TspDocNoteField
            initial=""
            submitLabel={t('components.terminal-pane.tsp.doc.comment', 'Comment')}
            allowEmpty={false}
            onSubmit={onCreate}
            onCancel={onCancelDraft}
          />
        </div>
      ) : null}
      {comments.map((comment) => (
        <TspDocCommentCard
          key={comment.id}
          comment={comment}
          active={comment.id === activeId}
          editable={editable}
          onHover={onHover}
          onReveal={onReveal}
          onSave={onSave}
          onDelete={onDelete}
        />
      ))}
    </aside>
  )
}
