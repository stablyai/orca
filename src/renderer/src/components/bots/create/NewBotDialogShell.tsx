import { useRef, type ReactNode, type RefObject } from 'react'
import { Dialog, DialogContent } from '@/components/ui/dialog'
import { preventOutsideDismissWhenDirty } from '@/lib/overlay-interaction/outside-dismiss-guard'
import { focusBotDialogName, newBotDialogLayout } from './bot-dialog-layout'

export function useNewBotFocusReturn(returnFocusTo?: RefObject<HTMLElement | null>): {
  markCreated: () => void
  onCloseAutoFocus: (event: Event) => void
} {
  const created = useRef(false)
  return {
    markCreated: () => {
      created.current = true
    },
    onCloseAutoFocus: (event) => {
      // Give the new bot's composer focus when its page opens.
      if (created.current) {
        created.current = false
        event.preventDefault()
      } else if (returnFocusTo?.current) {
        event.preventDefault()
        returnFocusTo.current.focus()
      }
    }
  }
}

export function NewBotDialogShell({
  embedded,
  open,
  onOpenChange,
  hasUnsavedDraft,
  shared,
  wide,
  described,
  initialFocus,
  onCloseAutoFocus,
  dialogs,
  children
}: {
  embedded: boolean
  open: boolean
  onOpenChange: (open: boolean) => void
  hasUnsavedDraft: boolean
  shared: boolean
  wide: boolean
  described: boolean
  initialFocus: RefObject<HTMLElement | null>
  onCloseAutoFocus: (event: Event) => void
  dialogs: ReactNode
  children: ReactNode
}): React.JSX.Element {
  if (embedded && !shared) {
    return (
      <>
        {children}
        {dialogs}
      </>
    )
  }
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        {...newBotDialogLayout(wide ? 'wide' : 'default')}
        // Running someone else's instructions: a plugin theme never restyles it.
        surface={shared ? 'security' : undefined}
        // Only a proposal's origin describes it; without one there is no description to point at.
        {...(described ? {} : { 'aria-describedby': undefined })}
        onInteractOutside={preventOutsideDismissWhenDirty(() => hasUnsavedDraft)}
        onOpenAutoFocus={(event) => {
          event.preventDefault()
          const target = initialFocus.current
          if (target instanceof HTMLInputElement) {
            focusBotDialogName(target)
          } else {
            target?.focus()
          }
        }}
        onCloseAutoFocus={onCloseAutoFocus}
      >
        {children}
      </DialogContent>
      {dialogs}
    </Dialog>
  )
}
