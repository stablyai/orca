import { Play } from 'lucide-react'
import { useState, useTransition } from 'react'
import { useComposedRefs } from 'radix-ui/internal'
import { toast } from 'sonner'
import { Badge } from '@/components/ui/badge'
import { LoadingSpinner } from '@/components/ui/LoadingSpinner'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { errorMessage } from '#shared/errors/error-message'

/** Resuming removes the focused item, so arrow keys need its row, or the menu when the row is disabled. */
function returnFocusOnRemoval(item: HTMLButtonElement): () => void {
  return () => {
    if (item === document.activeElement) {
      const row = item.parentElement?.querySelector<HTMLElement>(
        '[data-variant=account-row]:not([data-disabled])'
      )
      const target = row ?? item.closest<HTMLElement>('[role=menu]')
      target?.focus({ preventScroll: true })
    }
  }
}

const ITEM_AFTER_KEY: Record<
  string,
  (items: HTMLElement[], index: number) => HTMLElement | undefined
> = {
  ArrowUp: (items, index) => items[index - 1],
  ArrowDown: (items, index) => items[index + 1],
  Home: (items) => items[0],
  PageUp: (items) => items[0],
  End: (items) => items.at(-1),
  PageDown: (items) => items.at(-1)
}

function handleKeyDown(event: React.KeyboardEvent<HTMLButtonElement>): void {
  // Why: a held key would press again, and a space would start the menu's type-to-find.
  if (event.key === 'Enter' || event.key === ' ') {
    event.stopPropagation()
    if (event.repeat) {
      event.preventDefault()
    }
    return
  }
  const pickItem = Object.hasOwn(ITEM_AFTER_KEY, event.key) ? ITEM_AFTER_KEY[event.key] : undefined
  if (!pickItem) {
    return
  }
  event.preventDefault()
  const items = [
    ...(event.currentTarget
      .closest('[role=menu]')
      ?.querySelectorAll<HTMLElement>('[role^=menuitem]:not([data-disabled])') ?? [])
  ]
  pickItem(items, items.indexOf(event.currentTarget))?.focus()
}

/**
 * Covers a row's paused badge, beside the row so it never selects it. Not a Radix item: each one
 * adds quadratic work to every arrow key, so the row hands focus here and arrow keys leave from here.
 */
export function ResumeAccountItem({
  ref,
  accountLabel,
  onResume
}: {
  ref: React.Ref<HTMLButtonElement>
  accountLabel: string
  onResume: () => Promise<void>
}): React.JSX.Element {
  const t = useTranslate()
  const [saving, startSaving] = useTransition()
  const [focused, setFocused] = useState(false)
  const composedRef = useComposedRefs(ref, returnFocusOnRemoval)
  const resumeText = t('accounts.pause.resume', 'Resume account for auto switching')
  const resume = (): void => {
    if (saving) {
      return
    }
    startSaving(async () => {
      try {
        await onResume()
      } catch (error) {
        toast.error(
          t('accounts.automaticSwitch.saveFailed', 'Could not save automatic account switching'),
          { description: errorMessage(error) }
        )
      }
    })
  }
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <button
          ref={composedRef}
          type="button"
          role="menuitem"
          tabIndex={-1}
          data-resume-account=""
          data-highlighted={focused ? '' : undefined}
          aria-label={`${resumeText}: ${accountLabel}`}
          aria-busy={saving || undefined}
          className="group/resume absolute top-[anchor(center)] left-[anchor(center)] flex size-6 -translate-1/2 items-center justify-center outline-hidden [position-anchor:--paused-account]"
          onFocus={() => setFocused(true)}
          onBlur={() => setFocused(false)}
          onKeyDown={handleKeyDown}
          onClick={resume}
        >
          <span
            className={cn(
              'flex shrink-0',
              !saving && 'opacity-0 group-hover/resume:opacity-100 group-focus/resume:opacity-100'
            )}
          >
            <Badge variant="accountIconAction">
              {saving ? (
                <LoadingSpinner className="size-2.5" />
              ) : (
                <Play aria-hidden="true" className="size-2.5 fill-current" />
              )}
            </Badge>
          </span>
        </button>
      </TooltipTrigger>
      <TooltipContent side="top" sideOffset={6}>
        {resumeText}
      </TooltipContent>
    </Tooltip>
  )
}
