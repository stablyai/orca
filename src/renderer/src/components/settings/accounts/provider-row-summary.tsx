import type { ReactNode, RefObject } from 'react'
import { observeElementResize } from '@/lib/dom/shared-resize-observer'
import { cn } from '@/lib/class-names'
import { AccountCutText } from './account-cut-text'

/** Publishes the room a row's buttons take, in the shown language: beside its name, or on a line under it. */
export function measureProviderActions(actions: HTMLElement | null): (() => void) | undefined {
  const row = actions?.parentElement
  if (!actions || !row) {
    return undefined
  }
  const publish = (): void => {
    const ownLine = getComputedStyle(actions).getPropertyValue('--own-line') === '1'
    row.style.setProperty('--provider-actions', `${ownLine ? 0 : actions.offsetWidth}px`)
    row.style.setProperty('--provider-actions-line', `${ownLine ? actions.offsetHeight : 0}px`)
  }
  publish()
  return observeElementResize(actions, publish)
}

/** A provider's own row: its name, then the account in use, small and quiet. */
export function ProviderRowName({
  title,
  matches,
  summary,
  wideOnly = false,
  summaryRef,
  hint,
  hintShown,
  onHintShownChange
}: {
  title: ReactNode
  /** How many accounts a search found, such as "1/3". */
  matches?: ReactNode
  summary?: string | null
  /** It names no account in use, so narrow rows leave it out. */
  wideOnly?: boolean
  summaryRef?: RefObject<HTMLSpanElement | null>
  /** What the account in use is, on hover of its name or keyboard focus of the row. */
  hint?: string
  hintShown?: boolean
  onHintShownChange?: (shown: boolean) => void
}): React.JSX.Element {
  return (
    <span className="col-start-1 row-start-1 flex min-h-10 min-w-0 items-center gap-2 pr-[var(--provider-actions,0px)] @min-[670px]/providers:pr-[calc(var(--provider-actions,6rem)+1rem)]">
      <span className="min-w-0 font-semibold text-settings-heading [overflow-wrap:anywhere] @min-[670px]/providers:shrink-0">
        {title}
      </span>
      {matches}
      {summary ? (
        <span
          ref={summaryRef}
          className={cn(
            'min-w-0',
            // Only takes the room the provider's name leaves.
            wideOnly
              ? '@max-[670px]/providers:hidden'
              : '@max-[670px]/providers:mr-2 @max-[670px]/providers:flex-1'
          )}
        >
          <AccountCutText
            text={summary}
            hint={hint}
            open={hintShown}
            onOpenChange={onHintShownChange}
            className="w-fit text-xs font-normal text-muted-foreground"
          />
        </span>
      ) : null}
    </span>
  )
}
