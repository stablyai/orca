import { Play } from 'lucide-react'
import { useState, useTransition } from 'react'
import { useComposedRefs } from 'radix-ui/internal'
import { toast } from 'sonner'
import { LoadingSpinner } from '@/components/ui/LoadingSpinner'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useTranslate } from '@/i18n/use-translate'
import { errorMessage } from '#shared/errors/error-message'

/** Resuming removes the focused button. The menu takes focus, as Enter on the row would switch accounts. */
function returnFocusToMenu(item: HTMLButtonElement): () => void {
  return () => {
    if (item === document.activeElement) {
      item.closest<HTMLElement>('[role=menu]')?.focus({ preventScroll: true })
    }
  }
}

/** Radix picks the row a press is released over, so a press that began here must not count there. */
function keepReleaseOffRows({ pointerId }: React.PointerEvent): void {
  const press = new AbortController()
  const endPress = (event: PointerEvent): void => {
    if (event.pointerId === pointerId) {
      event.preventDefault()
      press.abort()
    }
  }
  // Why the window: the button may be gone before the release.
  const options = { capture: true, signal: press.signal }
  window.addEventListener('pointerup', endPress, options)
  window.addEventListener('pointercancel', endPress, options)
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
  // Why Enter only, once: a held key would press again, and a space may be part of a type-to-find search.
  if (event.key === ' ' || (event.key === 'Enter' && event.repeat)) {
    event.preventDefault()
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
 * Sits after a row's "Paused", but beside the row so it never selects it. Not a Radix item: each one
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
  const composedRef = useComposedRefs(ref, returnFocusToMenu)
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
          className="absolute top-[anchor(center)] left-[anchor(center)] flex size-6 -translate-1/2 items-center justify-center text-foreground/60 outline-hidden hover:text-foreground focus:text-foreground [position-anchor:--resume-account]"
          onFocus={() => setFocused(true)}
          onBlur={() => setFocused(false)}
          onKeyDown={handleKeyDown}
          onPointerDown={keepReleaseOffRows}
          onClick={resume}
        >
          {saving ? (
            <LoadingSpinner className="size-3" />
          ) : (
            <Play aria-hidden="true" className="size-3 translate-x-[0.5px] fill-current stroke-0" />
          )}
        </button>
      </TooltipTrigger>
      <TooltipContent side="bottom" sideOffset={2}>
        {resumeText}
      </TooltipContent>
    </Tooltip>
  )
}
