import { useEffect, useState } from 'react'
import { createPortal } from 'react-dom'
import { toast } from 'sonner'
import { isMemberRefusalSentence } from '@/runtime/rpc/calls/bot-member-refusal'

/** The parts of the window a refusal can be read in, innermost first. */
const PLACES = '[role="dialog"], [data-right-sidebar-panel-column], [data-tab-group-body-id]'

/** A bot's computer refusing a team Member, said once where they are instead of as a pop-up: every
 *  caller reports its failure as a toast, so the refusals among them are taken out here. */
export function MemberRefusalLine(): React.JSX.Element | null {
  const [refusal, setRefusal] = useState<{ sentence: string; place: Element } | null>(null)
  useEffect(() => {
    const showError = toast.error
    let pressed: Element | null = null
    const onPress = (event: Event): void => {
      pressed = event.target instanceof Element ? event.target : null
      setRefusal(null)
    }
    toast.error = (message, data) => {
      const sentence = [message, data?.description].find(isMemberRefusalSentence)
      // A menu's item is gone by now; the focus went back to where the menu was opened.
      const place =
        (pressed?.isConnected ? pressed.closest(PLACES) : null) ??
        document.activeElement?.closest(PLACES) ??
        document.querySelector('[data-tab-group-body-id]')
      if (typeof sentence !== 'string' || !place) {
        return showError(message, data)
      }
      setRefusal({ sentence, place })
      return data?.id ?? ''
    }
    document.addEventListener('pointerdown', onPress, true)
    return () => {
      toast.error = showError
      document.removeEventListener('pointerdown', onPress, true)
    }
  }, [])
  return refusal?.place.isConnected
    ? createPortal(
        <p
          role="status"
          className="absolute inset-x-0 top-0 z-10 border-b border-border bg-background px-4 py-2 text-xs text-muted-foreground in-[[role=dialog]]:static in-[[role=dialog]]:border-0 in-[[role=dialog]]:p-0"
        >
          {refusal.sentence}
        </p>,
        refusal.place
      )
    : null
}
