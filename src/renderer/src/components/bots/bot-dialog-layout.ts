import type { ComponentProps, RefObject } from 'react'
import type { DialogContent } from '@/components/ui/dialog'
import { cn } from '@/lib/class-names'
import { keyboardNavMarkerHandlers } from './new-bot-bare-fields'

export type BotDialogDismissRef = RefObject<(() => void) | null>
type ContentProps = ComponentProps<typeof DialogContent>

export function newBotDialogLayout(mode: 'sidebar' | 'wide' | 'default'): ContentProps {
  return {
    size: 'form',
    showCloseButton: true,
    className: cn(
      'max-h-[calc(100dvh-2rem)] w-[calc(100%-2rem)] grid-rows-[auto_minmax(0,1fr)] overflow-hidden',
      mode === 'wide' && 'max-w-xl sm:max-w-xl',
      mode === 'sidebar' && 'h-110'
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
      sidebar && (editing ? 'h-160' : 'h-110')
    ),
    ...(!editing && { 'aria-describedby': undefined })
  }
}
