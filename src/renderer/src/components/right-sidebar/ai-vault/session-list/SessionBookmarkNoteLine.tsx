import { StickyNote } from 'lucide-react'
import { useTranslate } from '@/i18n/use-translate'

/** A bookmarked session's note, under its title: the user's reason for keeping it. */
export function SessionBookmarkNoteLine({ note }: { note: string }): React.JSX.Element {
  const t = useTranslate()
  return (
    <div
      data-testid="ai-vault-session-bookmark-note"
      className="mt-0.5 flex min-w-0 items-start gap-1 text-[12px] leading-4 text-foreground/80"
      title={note}
    >
      <StickyNote
        className="mt-0.5 size-3 shrink-0 text-muted-foreground"
        aria-label={t('aiVault.bookmarks.noteLabel', 'Note')}
        role="img"
      />
      <span className="min-w-0 line-clamp-1 [overflow-wrap:anywhere]">{note}</span>
    </div>
  )
}
