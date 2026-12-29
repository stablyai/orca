import { useLayoutEffect, useRef, type ComponentProps, type RefObject } from 'react'
import type { DialogContent } from '@/components/ui/dialog'
import { cn } from '@/lib/class-names'
import { keyboardNavMarkerHandlers } from './new-bot-bare-fields'

/** What a form tells the dialog around it: how to close, and whether that would lose anything. */
export type BotDialogDismissRef = RefObject<{
  dismiss: () => void
  hasUnsavedDraft: boolean
} | null>
type ContentProps = ComponentProps<typeof DialogContent>

export function focusBotDialogName(input: HTMLInputElement): void {
  input.focus({ preventScroll: true })
  if (document.activeElement === input && input.value) {
    input.select()
  }
}

export function useBotDialogNameRef(embedded: boolean): RefObject<HTMLInputElement | null> {
  const ref = useRef<HTMLInputElement>(null)
  useLayoutEffect(() => {
    const input = ref.current
    if (embedded && input && input.closest('[role="dialog"]') === document.activeElement) {
      focusBotDialogName(input)
    }
  }, [embedded])
  return ref
}

export function newBotDialogLayout(mode: 'sidebar' | 'wide' | 'default'): ContentProps {
  return {
    size: 'form',
    showCloseButton: true,
    className: cn(
      'max-h-[calc(100dvh-2rem)] w-[calc(100%-2rem)] grid-rows-[auto_minmax(0,1fr)] overflow-hidden',
      mode === 'wide' && 'max-w-xl sm:max-w-xl',
      mode === 'sidebar' && 'has-[>[data-bot-dialog-pending]]:h-110'
    ),
    ...keyboardNavMarkerHandlers
  }
}

export function groupDialogLayout(editing: boolean, sidebar = false): ContentProps {
  return {
    scrollable: true,
    density: editing ? 'default' : 'compact',
    className: cn(
      'sm:max-w-md',
      !editing && 'w-[calc(100%-2rem)] max-w-md grid-rows-[auto_auto_auto_minmax(3.5rem,1fr)]',
      sidebar &&
        (editing
          ? 'has-[>[data-bot-dialog-pending]]:h-160'
          : 'has-[>[data-bot-dialog-pending]]:h-110')
    ),
    ...(!editing && { 'aria-describedby': undefined })
  }
}
