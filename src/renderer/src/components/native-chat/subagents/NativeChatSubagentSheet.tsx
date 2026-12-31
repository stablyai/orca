import { useContext, useEffect, useLayoutEffect, useRef } from 'react'
import { createPortal } from 'react-dom'
import {
  closeNativeChatSubagentOnEscape,
  NATIVE_CHAT_SUBAGENT_SHEET_ATTRIBUTE
} from '@/lib/agent-session/navigation/native-chat-open-subagent'
import { NativeChatSubagentSheetHost } from './NativeChatSubagentSheetLayer'
import { trapNativeChatSubagentSheetTab } from './native-chat-subagent-sheet-tab'

/** A subagent's own chat, filling its pane; the conversation stays mounted, inert, beneath it. */
export function NativeChatSubagentSheet({
  paneKey,
  agentId,
  titleId,
  children
}: {
  paneKey: string
  agentId: string
  titleId: string
  children: React.ReactNode
}): React.JSX.Element | null {
  const host = useContext(NativeChatSubagentSheetHost)
  const sheetRef = useRef<HTMLDivElement>(null)
  const setShown = host?.setShown
  const element = host?.element ?? null
  const promptSlot = host?.promptSlot ?? null
  useLayoutEffect(() => {
    if (!element) {
      return undefined
    }
    setShown?.(true)
    return () => setShown?.(false)
  }, [element, setShown])
  // Opening, or a swap that dropped focus with the view it was in, lands on the sheet itself.
  useLayoutEffect(() => {
    const sheet = sheetRef.current
    const active = document.activeElement
    if (sheet && (active === null || active === document.body || !sheet.contains(active))) {
      sheet.focus({ preventScroll: true })
    }
  }, [agentId, element])
  // An answered prompt disables or removes the control that had focus, which drops focus to the body
  // (a removed node may not even fire focusout); the sheet takes it back so Esc and Tab still reach it.
  // Only the prompt's controls: a Stop that ends hands its focus to Close itself.
  useEffect(() => {
    const sheet = sheetRef.current
    if (!sheet || !promptSlot) {
      return undefined
    }
    let last: Element | null = null
    let frame = 0
    const onFocusIn = (event: FocusEvent): void => {
      last =
        event.target instanceof Element && promptSlot.contains(event.target) ? event.target : null
    }
    const reclaim = (): void => {
      cancelAnimationFrame(frame)
      frame = requestAnimationFrame(() => {
        const active = document.activeElement
        const lost = active === null || active === document.body
        // Only a control that is gone or disabled; a click elsewhere in the app keeps its focus.
        const gone = last !== null && (!sheet.contains(last) || last.matches(':disabled'))
        if (lost && gone && sheet.isConnected) {
          sheet.focus({ preventScroll: true })
        }
      })
    }
    const onFocusOut = (event: FocusEvent): void => {
      if (event.relatedTarget === null) {
        reclaim()
      }
    }
    sheet.addEventListener('focusin', onFocusIn)
    sheet.addEventListener('focusout', onFocusOut)
    const observer = new MutationObserver(reclaim)
    observer.observe(promptSlot, { childList: true, subtree: true, attributeFilter: ['disabled'] })
    return () => {
      cancelAnimationFrame(frame)
      observer.disconnect()
      sheet.removeEventListener('focusin', onFocusIn)
      sheet.removeEventListener('focusout', onFocusOut)
    }
  }, [element, promptSlot])
  if (!element) {
    return null
  }
  return createPortal(
    <div
      ref={sheetRef}
      {...{ [NATIVE_CHAT_SUBAGENT_SHEET_ATTRIBUTE]: '' }}
      role="dialog"
      aria-modal="true"
      aria-labelledby={titleId}
      tabIndex={-1}
      onKeyDown={(event) => {
        trapNativeChatSubagentSheetTab(event, event.currentTarget)
        closeNativeChatSubagentOnEscape(event, paneKey)
      }}
      className="@container/subagent-sheet absolute inset-0 z-40 flex flex-col overflow-hidden bg-chat-canvas [--chat-pane:var(--chat-canvas)] outline-none animate-in fade-in-0 duration-100 motion-reduce:animate-none"
    >
      {children}
      {/* At most half the sheet, or in a short one the room an approval needs to show its request and answers, so a tall prompt scrolls inside; the rows' gutter keeps its edges on theirs. */}
      <div
        ref={host?.setPromptSlot}
        className="flex max-h-[max(50%,min(calc(var(--spacing)*80),calc(100%-var(--spacing)*16)))] min-h-0 shrink-0 flex-col scrollbar-sleek overflow-y-auto px-4 pb-4 [scrollbar-gutter:stable_both-edges] empty:hidden"
      />
    </div>,
    element
  )
}
