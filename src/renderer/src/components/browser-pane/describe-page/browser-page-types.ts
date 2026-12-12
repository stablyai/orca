import type { RuntimeBrowserClientPlacement } from '../../../../../shared/browser/client-hosting/runtime-browser-placement'
import type { Dispatch, MutableRefObject, RefObject, SetStateAction } from 'react'
import type { BrowserDomNavDirection } from '../../../../../shared/browser/element-grab/browser-dom-navigation'
import type {
  BrowserAnnotationIntent,
  BrowserGrabPayload,
  BrowserPageAnnotation,
  GrabIntent
} from '../../../../../shared/browser/element-grab/browser-grab-types'
import type { BrowserContextMenuRequestedEvent } from '../../../../../shared/browser/guest-lifecycle/browser-guest-events'
import type { BrowserPage as BrowserPageState } from '../../../../../shared/browser/workspaces/browser-workspace-types'
import type { BrowserPageLoadingOwner } from '@/lib/browser/browser-page-loading-ownership'
import type { GrabModeHook } from '../annotate/grab/useGrabMode'
import type { BrowserAnnotationsClearRequest } from '../annotate/delivery/use-browser-page-annotation-send'
import type { BrowserOverlayViewport, OverlayRectSource } from './browser-annotation-geometry'

export type BrowserTabPageState = Partial<
  Pick<
    BrowserPageState,
    'title' | 'loading' | 'faviconUrl' | 'canGoBack' | 'canGoForward' | 'loadError'
  >
>

export type BrowserPageStateWriter = (
  pageId: string,
  updates: BrowserTabPageState,
  loadingOwner?: BrowserPageLoadingOwner
) => void

export type BrowserPageUrlSetter = (
  tabId: string,
  url: string,
  options?: { preserveLoadError?: boolean }
) => void

/** 'owned-target' panes answer only chords from their own overlay; '-focused' marks the one in the focused split. */
export type BrowserChromeShortcutScope =
  | 'focused'
  | 'inactive'
  | 'owned-target'
  | 'owned-target-focused'

export type BrowserPageContextMenuState = Pick<
  BrowserContextMenuRequestedEvent,
  'linkUrl' | 'pageUrl' | 'selectionText' | 'editable' | 'image' | 'extensionMenu'
> & {
  x: number
  y: number
  /** Where the click landed in the guest's own viewport, for inspect and copy-image. */
  pagePoint: { x: number; y: number }
}

export type BrowserPageGrabToastState = {
  message: string
  type: 'success' | 'error'
  x: number
  y: number
  below: boolean
  payload: BrowserGrabPayload | null
  /** A text copy, the only success the palette's Copy button reports as Copied. */
  copied?: boolean
}

/** Shows the toast beside the element; `copied` marks a text copy (see BrowserPageGrabToastState). */
export type ShowGrabToast = (
  message: string,
  type: BrowserPageGrabToastState['type'],
  payload?: BrowserGrabPayload | null,
  copied?: boolean
) => void

export type BrowserPageGrabAnnotationsOptions = {
  /** Scopes the stored annotations. Stable for the life of the surface. */
  browserTabId: string
  /** Guest target ID defaults to the annotation scope; previews may remint it during recovery without orphaning stored annotations. */
  toolTargetId?: string
  isActive: boolean
  grab: GrabModeHook
  containerRef: MutableRefObject<HTMLDivElement | null>
  trackingContainer?: HTMLDivElement | null
  trackingScroller?: HTMLDivElement | null
  /** The guest's drawn surface: a webview, or a streamed frame scaled from the remote viewport. */
  guestSurfaceRef: RefObject<OverlayRectSource | null>
  setBrowserOverlayViewport: Dispatch<SetStateAction<BrowserOverlayViewport>>
  browserAnnotationsLength: number
}

export type BrowserPageGrabAnnotations = {
  grabIntent: GrabIntent
  startGrabIntent: (nextIntent: GrabIntent) => void
  pendingAnnotationPayload: BrowserGrabPayload | null
  setPendingAnnotationPayload: Dispatch<SetStateAction<BrowserGrabPayload | null>>
  /** Elements accumulated via multi-selection (Shift/Cmd/Ctrl+click or + Add element). */
  selectedPayloads: BrowserGrabPayload[]
  handleOpenPendingFromSelection: () => void
  handlePickMoreElements: () => void
  handleRemoveSelectedElement: (index: number) => void
  handleClearSelectedElements: () => void
  handleCopySelectedElements: () => boolean
  handleCutSelectedElements: () => boolean
  handleNavigateGrabSelection?: (direction: BrowserDomNavDirection) => void
  grabToast: BrowserPageGrabToastState | null
  setGrabToast: Dispatch<SetStateAction<BrowserPageGrabToastState | null>>
  grabToastTimerRef: MutableRefObject<ReturnType<typeof setTimeout> | undefined>
  dismissGrabToast: () => void
  /** Copies a grab screenshot; `onSettled` runs only while that copy still owns the toast. */
  copyGrabScreenshot: (dataUrl: string, onSettled: (copied: boolean) => void) => void
  /** Copies the picker's current pick, or a pick the palette still holds after the picker rearmed. */
  handleGrabCopy: (held?: BrowserGrabPayload) => void
  handleGrabCopyScreenshot: (held?: BrowserGrabPayload) => void
  grabMenuActionTakenRef: MutableRefObject<boolean>
  handleAddBrowserAnnotation: (
    comment: string,
    intent: BrowserAnnotationIntent,
    imagePaths?: string[]
  ) => void
  handleCancelPendingBrowserAnnotation: () => void
  cancelPendingBrowserCapture: () => void
  handleGrabActionShortcut: (key: 'c' | 's') => void
}

export type BrowserPageRecoveryNavigationValidation = {
  committed: boolean
  started: boolean
  targetUrl: string
}

export type BrowserPageNavigateEvent = {
  url?: string
  isMainFrame?: boolean
}

export type BrowserPageFailLoadEvent = {
  errorCode?: number
  errorDescription?: string
  validatedURL?: string
  isMainFrame?: boolean
}

export type BrowserPageAnnotationTrayProps = {
  /** Bumped by the palette's note count: expand the list and move focus to it. */
  revealSignal?: number
  /** Set while the annotate palette owns the list: Esc closes it. */
  onDismiss?: () => void
  /** Where the list sits when opened from the palette's note count (under the chip); default bottom-right. */
  placement?: React.CSSProperties
  browserAnnotations: BrowserPageAnnotation[]
  currentUrl?: string
  annotationTraySendOpen: boolean
  handleAnnotationTraySendOpenChange: (open: boolean) => void
  worktreeId: string
  activeGroupId: string | undefined
  browserAnnotationsPrompt: string
  sendableImagePaths?: readonly string[]
  includePageDetails: boolean
  handleIncludePageDetailsChange: (include: boolean) => void
  handleBrowserAnnotationsSentToAgent: () => void
  handleBrowserAnnotationsHandedOff: (delivered: Promise<unknown>) => void
  canSendBrowserAnnotations: () => boolean
  handleCopyBrowserAnnotations: () => void
  browserAnnotationsCopied: boolean
  createBrowserAnnotationsClearRequest: () => BrowserAnnotationsClearRequest
  sendableAnnotationCount: number
  handleDeleteBrowserAnnotation: (annotationId: string) => void
  handleUpdateBrowserAnnotation: (
    annotationId: string,
    comment: string,
    intent: BrowserAnnotationIntent,
    imagePaths: string[]
  ) => void
}

export type BrowserPagePaneProps = {
  browserTab: BrowserPageState
  workspaceId: string
  worktreeId: string
  sessionProfileId: string | null
  sessionPartition: string | null
  isActive: boolean
  chromeShortcutScope: BrowserChromeShortcutScope
  isAutomationVisible: boolean
  isMobileDriven: boolean
  isRemotelyViewed: boolean
  isMountAdmitted?: boolean
  inputLocked: boolean
  onUpdatePageState: (tabId: string, updates: BrowserTabPageState) => void
  onSetUrl: BrowserPageUrlSetter
}

export type ClientHostedBrowserPagePaneProps = {
  browserTab: BrowserPageState
  workspaceId: string
  runtimeEnvironmentId: string
  worktreeId: string
  /** Null while the tab is still an optimistic stage: the host mints the placement, not this client. */
  placement: RuntimeBrowserClientPlacement | null
  isActive: boolean
  chromeShortcutScope: BrowserChromeShortcutScope
  onUpdatePageState: (tabId: string, updates: BrowserTabPageState) => void
  onSetUrl: BrowserPageUrlSetter
}
