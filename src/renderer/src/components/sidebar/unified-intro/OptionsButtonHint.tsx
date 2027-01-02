import type { ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { X } from 'lucide-react'
import { Popper } from 'radix-ui/internal'
import { usePortalContainer } from '@/components/ui/portal-container-context'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { keepPaneFocusPressProps } from '@/lib/overlay-interaction/focus-keeping-press'
import { pressOnce } from './press-once'

/** The spot under the options button that the Threads hint and what follows it share. No Popover:
 *  that layer closes on outside presses and claims every Escape in the app. */
export function OptionsButtonHint({
  anchorRef,
  headingId,
  title,
  body,
  disabled = false,
  followsHint = false,
  onClose,
  onHoveredChange,
  onFocusChange,
  children
}: {
  anchorRef: React.RefObject<HTMLElement | null>
  headingId: string
  title: string
  body: string
  disabled?: boolean
  /** Takes the place of a hint already on screen, so it appears without an entrance. */
  followsHint?: boolean
  onClose: () => void
  onHoveredChange?: (hovered: boolean) => void
  onFocusChange?: (focused: boolean) => void
  children: ReactNode
}): React.JSX.Element {
  const t = useTranslate()
  const container = usePortalContainer()
  return (
    <Popper.Root>
      <Popper.Anchor virtualRef={anchorRef} />
      {createPortal(
        <Popper.Content
          role="group"
          aria-labelledby={headingId}
          side="bottom"
          align="end"
          alignOffset={-6}
          sideOffset={8}
          hideWhenDetached
          // Below dialogs (z-50), which can open while this waits.
          className={cn(
            'isolate z-40 w-52 origin-(--radix-popper-transform-origin) rounded-lg border border-(--notice-border) bg-(--notice-surface) p-2.5 text-xs text-popover-foreground shadow-notice outline-none [--accent:var(--notice-accent)] [--accent-foreground:var(--notice-accent-foreground)] [--secondary:var(--notice-secondary)] [--secondary-foreground:var(--popover-foreground)] [&>span:has(>[data-slot=options-hint-arrow])]:z-10',
            !followsHint &&
              'animate-in fade-in-0 motion-safe:zoom-in-95 motion-safe:slide-in-from-top-2'
          )}
          onPointerEnter={() => onHoveredChange?.(true)}
          onPointerLeave={() => onHoveredChange?.(false)}
          onFocus={() => onFocusChange?.(true)}
          onBlur={(event) => {
            if (!event.currentTarget.contains(event.relatedTarget)) {
              onFocusChange?.(false)
            }
          }}
          onKeyDown={(event) => {
            if (event.key === 'Escape' && !disabled) {
              event.preventDefault()
              event.stopPropagation()
              onClose()
            }
          }}
        >
          <Popper.Arrow
            data-slot="options-hint-arrow"
            className="size-2.5 translate-y-[calc(-50%_-_0.5px)] rotate-45 rounded-br-[2px] border-r border-b border-(--notice-border) bg-(--notice-surface) fill-transparent"
          />
          <div role={followsHint ? 'status' : undefined}>
            <div id={headingId} className="pr-6 font-semibold">
              {title}
            </div>
            <p className="mt-0.5 leading-snug text-(--notice-description)">{body}</p>
          </div>
          {children}
          <button
            type="button"
            aria-label={t('sidebar.unified.intro.close', 'Close')}
            disabled={disabled}
            {...keepPaneFocusPressProps}
            onClick={pressOnce(onClose)}
            className="absolute top-1.5 right-1.5 grid size-6 cursor-pointer place-items-center rounded-md text-(--notice-description) transition-colors hover:bg-(--notice-accent) hover:text-(--notice-accent-foreground) focus-visible:text-popover-foreground focus-visible:ring-[3px] focus-visible:ring-ring/50 focus-visible:outline-none disabled:pointer-events-none disabled:opacity-40"
          >
            <X className="size-3.5" aria-hidden="true" />
          </button>
        </Popper.Content>,
        container ?? document.body
      )}
    </Popper.Root>
  )
}
