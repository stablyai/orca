import { useEffect, useState } from 'react'
import { createPortal } from 'react-dom'
import { toast } from 'sonner'
import { cn } from '@/lib/class-names'
import { isMemberRefusalSentence } from '@/runtime/rpc/calls/bot-member-refusal'

/** The parts of the window a refusal can be read in, innermost first. */
const PLACES = '[role="dialog"], [data-right-sidebar-panel-column], [data-tab-group-body-id]'

/** A bot's computer refusing a team Member, said once where they are instead of as a pop-up: every
 *  caller reports its failure as a toast, so the refusals among them are taken out here. */
export function MemberRefusalLine(): React.JSX.Element | null {
  const [refusal, setRefusal] = useState<{ sentence: string; place: Element } | null>(null)
  useEffect(() => {
    const showError = toast.error
    const clear = (): void => setRefusal(null)
    toast.error = (message, data) => {
      const sentence = [message, data?.description].find(isMemberRefusalSentence)
      const place =
        document.activeElement?.closest(PLACES) ??
        document.querySelector('[data-tab-group-body-id]')
      if (typeof sentence !== 'string' || !place) {
        return showError(message, data)
      }
      setRefusal({ sentence, place })
      return data?.id ?? ''
    }
    document.addEventListener('pointerdown', clear, true)
    return () => {
      toast.error = showError
      document.removeEventListener('pointerdown', clear, true)
    }
  }, [])
  return refusal?.place.isConnected
    ? createPortal(
        <p
          role="status"
          className={cn(
            'text-xs text-muted-foreground',
            // A pane's bottom holds the composer; a panel's top its tabs.
            refusal.place.matches('[data-tab-group-body-id]')
              ? 'absolute inset-x-0 top-0 z-10 border-b border-border bg-background px-4 py-2'
              : !refusal.place.matches('[role="dialog"]') && 'border-t border-border px-4 py-2'
          )}
        >
          {refusal.sentence}
        </p>,
        refusal.place
      )
    : null
}
