import { useTranslate } from '@/i18n/use-translate'
import type { CreateWarningExtra } from '@/store/slices/worktrees/create/workspace-create-warning-copy'
import { Button } from '../../../ui/button'

export type CreateWarningToastBodyProps = {
  toastId: string
  cause: string
  extras: readonly CreateWarningExtra[]
  toggle: 'more' | 'details' | null
  expanded: boolean
  onToggle: () => void
}

function stopSwipe(event: React.PointerEvent): void {
  event.stopPropagation()
}

/** Controlled, so re-issuing the toast by id redraws it in place and keeps the toggle's focus. */
export function CreateWarningToastBody({
  toastId,
  cause,
  extras,
  toggle,
  expanded,
  onToggle
}: CreateWarningToastBodyProps): React.JSX.Element {
  const t = useTranslate()
  const listId = `${toastId}:extras`
  // The visible label is the accessible name, so no aria-label overrides it.
  const label = expanded
    ? t('workspaceCreateWarning.showLess', 'Show less')
    : toggle === 'details'
      ? t('workspaceCreateWarning.showDetails', 'Show details')
      : t('workspaceCreateWarning.moreCount', 'Show {{count}} more', {
          count: extras.length,
          defaultValue_one: 'Show {{count}} more'
        })
  return (
    // Sonner starts a swipe-to-dismiss on pointer down; selecting text or dragging the list's
    // scrollbar must not dismiss the toast. The list is inside, so this one stop covers it.
    <div className="flex w-full min-w-0 flex-col gap-1" onPointerDown={stopSwipe}>
      {cause ? (
        <p className="min-w-0 break-words text-sm leading-5 text-popover-foreground/80">{cause}</p>
      ) : null}
      {toggle ? (
        <Button
          type="button"
          variant="ghost-muted-disclosure"
          size="xs"
          className="-ml-2 self-start"
          aria-expanded={expanded}
          aria-controls={expanded ? listId : undefined}
          onClick={onToggle}
        >
          {label}
        </Button>
      ) : null}
      {expanded ? (
        // Focusable so keyboard users can scroll a list taller than its cap.
        <ul
          id={listId}
          tabIndex={0}
          className="scrollbar-sleek -mx-1.5 mt-1 flex max-h-48 flex-col gap-1.5 overflow-y-auto rounded-sm px-1.5 py-1 text-xs text-popover-foreground/80 outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
        >
          {extras.map((extra, index) => (
            // oxlint-disable-next-line react-doctor/no-array-index-as-key -- a toast's extras are fixed and never reorder.
            <li key={index} className="min-w-0 [overflow-wrap:anywhere]">
              {extra.title ? (
                // Its own line, so no locale needs punctuation between title and text.
                <span className="block font-medium text-popover-foreground">{extra.title}</span>
              ) : null}
              {extra.text}
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  )
}
