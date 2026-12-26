import type { ReactNode, RefObject } from 'react'
import {
  BrowserPageFeedbackBadge,
  type BrowserPageFeedbackBadgeHandle
} from '../feedback/browser-page-feedback-badge'
import { BrowserLinkStatusBubble } from '../feedback/browser-link-status-bubble'
import BrowserFind from '../find/BrowserFind'
import { BrowserPasswordFillDropdown } from '../../passwords/BrowserPasswordFillDropdown'

/** Isolated z-10 overlay layer over a client-hosted page so overlays sit above the body-mounted webview and below shell chrome. */
export function ClientHostedBrowserPageOverlays({
  browserPageId,
  isActive,
  containerRef,
  webviewRef,
  feedbackBadgeRef,
  findOpen,
  onCloseFind,
  guestGeneration,
  children
}: {
  browserPageId: string
  isActive: boolean
  containerRef: RefObject<HTMLDivElement | null>
  webviewRef: RefObject<Electron.WebviewTag | null>
  feedbackBadgeRef: RefObject<BrowserPageFeedbackBadgeHandle | null>
  findOpen: boolean
  onCloseFind: () => void
  guestGeneration: number | null
  children?: ReactNode
}): React.JSX.Element {
  return (
    <div
      ref={containerRef}
      data-client-hosted-browser-overlays=""
      className="pointer-events-none absolute inset-0 z-10 isolate"
    >
      <BrowserPageFeedbackBadge ref={feedbackBadgeRef} />
      <BrowserPasswordFillDropdown
        isActive={isActive}
        browserPageId={browserPageId}
        containerRef={containerRef}
        webviewRef={webviewRef}
      />
      <BrowserFind
        browserPageId={browserPageId}
        isOpen={findOpen}
        onClose={onCloseFind}
        webviewRef={webviewRef}
        guestGeneration={guestGeneration}
      />
      <BrowserLinkStatusBubble browserPageId={browserPageId} />
      {children}
    </div>
  )
}
