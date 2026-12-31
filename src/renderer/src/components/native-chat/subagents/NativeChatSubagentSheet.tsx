import { useContext, useEffect, useLayoutEffect, useRef } from 'react'
import { createPortal } from 'react-dom'
import { cn } from '@/lib/class-names'
import { isEditableTarget } from '@/lib/text-input/focus/editable-target'
import {
  closeNativeChatSubagentOnEscape,
  NATIVE_CHAT_SUBAGENT_SHEET_ATTRIBUTE
} from '@/lib/agent-session/navigation/native-chat-open-subagent'
import { NativeChatSubagentResizeHandle } from './NativeChatSubagentResizeHandle'
import { NativeChatSubagentSheetHost } from './NativeChatSubagentSheetLayer'
import { trapNativeChatSubagentSheetTab } from './native-chat-subagent-sheet-tab'
import {
  DEFAULT_SUBAGENT_BESIDE_WIDTH_PX,
  MIN_BESIDE_CONTAINER_WIDTH_PX
} from './subagent-detail-layout'

/** A subagent's own chat: either a modal sheet covering the pane or a live side pane beside it. */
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
  const presentation = host?.presentation ?? 'sheet'
  const isSheet = presentation === 'sheet'
  const besideWidthPx = host?.besideWidthPx ?? DEFAULT_SUBAGENT_BESIDE_WIDTH_PX
  const containerWidthPx = host?.containerWidthPx ?? MIN_BESIDE_CONTAINER_WIDTH_PX
  const commitBesideWidthPx = host?.commitBesideWidthPx
  useLayoutEffect(() => {
    if (!element) {
      return undefined
    }
    setShown?.(true)
    return () => setShown?.(false)
  }, [element, setShown])
  // Opening, or a swap that dropped focus with the view it was in, lands on the subagent surface
  // without stealing focus from an active composer or prompt input in beside mode.
  useLayoutEffect(() => {
    const sheet = sheetRef.current
    if (!sheet) {
      return
    }
    const active = document.activeElement
    if (active !== null && sheet.contains(active)) {
      return
    }
    if (!isSheet && active instanceof Element && isEditableTarget(active)) {
      return
    }
    sheet.focus({ preventScroll: true })
  }, [agentId, element, isSheet])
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
      {...{ [NATIVE_CHAT_SUBAGENT_SHEET_ATTRIBUTE]: presentation }}
      role={isSheet ? 'dialog' : 'region'}
      aria-modal={isSheet ? 'true' : undefined}
      aria-labelledby={titleId}
      tabIndex={-1}
      onKeyDown={(event) => {
        if (isSheet) {
          trapNativeChatSubagentSheetTab(event, event.currentTarget)
        }
        closeNativeChatSubagentOnEscape(event, paneKey)
      }}
      style={isSheet ? undefined : { width: `${besideWidthPx}px` }}
      className={cn(
        '@container/subagent-sheet flex flex-col overflow-hidden bg-chat-canvas [--chat-pane:var(--chat-canvas)] outline-none',
        isSheet
          ? 'absolute inset-0 z-40 animate-in fade-in-0 duration-100 motion-reduce:animate-none'
          : 'relative h-full min-h-0 shrink-0 border-l border-border'
      )}
    >
      {!isSheet && commitBesideWidthPx ? (
        <NativeChatSubagentResizeHandle
          paneRef={sheetRef}
          containerWidthPx={containerWidthPx}
          widthPx={besideWidthPx}
          onWidthCommit={commitBesideWidthPx}
        />
      ) : null}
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
