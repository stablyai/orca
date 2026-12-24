import type { MutableRefObject } from 'react'
import { useBrowserPageMarkupCapture } from '@/components/browser-pane/annotate/capture/use-browser-page-markup-capture'
import { useBrowserPageAnnotateTools } from '@/components/browser-pane/annotate/palette/use-browser-page-annotate-tools'
import { useBrowserGuestAnnotateTools } from '@/components/browser-pane/annotate/use-browser-guest-annotate-tools'
import { usePreviewFullscreenGuestEscape } from '@/components/editor/panel/use-preview-fullscreen'
import type { BrowserChromeShortcutScope } from '../describe-page/browser-page-types'

/** Use the stable browser page ID for annotations and tools so replacing the guest grant preserves both. */
export function useDocPreviewGuestTools({
  previewId,
  browserWorkspaceId,
  worktreeId,
  grantId,
  webviewRef,
  containerRef,
  toolsReady,
  isActive,
  chromeShortcutScope,
  documentGeneration,
  isFullscreen = false,
  onExitFullscreen
}: {
  previewId: string
  browserWorkspaceId: string
  worktreeId: string
  grantId: string | null
  webviewRef: MutableRefObject<Electron.WebviewTag | null>
  containerRef: MutableRefObject<HTMLDivElement | null>
  toolsReady: boolean
  isActive: boolean
  chromeShortcutScope: BrowserChromeShortcutScope
  documentGeneration: number
  isFullscreen?: boolean
  onExitFullscreen?: () => void
}) {
  const markup = useBrowserPageMarkupCapture(webviewRef)
  const toolTargetId = grantId === null ? '' : previewId
  const tools = useBrowserGuestAnnotateTools({
    browserPageId: previewId,
    // No tool target exists before the first grant commits; do not queue requests for a page without a document.
    toolTargetId,
    worktreeId,
    isActive: toolsReady,
    // Nothing has painted on a loading or failed preview, so there is no element to pick.
    toolsDisabled: !toolsReady,
    markupIsActive: markup.isActive,
    paletteKeys: true,
    containerRef,
    guestSurfaceRef: webviewRef,
    shortcuts: { workspaceId: browserWorkspaceId, chromeShortcutScope, bind: false }
  })
  const toolSwitch = useBrowserPageAnnotateTools({
    grab: tools.grab,
    grabAnnotations: tools.grabAnnotations,
    markup,
    browserTab: { id: previewId, loading: !toolsReady },
    documentGeneration,
    isBlankTab: false,
    isActive: isActive && toolsReady,
    workspaceId: browserWorkspaceId,
    chromeShortcutScope,
    canPickElements: toolsReady,
    toolTargetId,
    documentKey: `${grantId ?? ''}\n${documentGeneration}`,
    documentReady: toolsReady,
    shortcutsEnabled: isActive && toolsReady
  })
  usePreviewFullscreenGuestEscape({
    browserPageId: previewId,
    isFullscreen,
    hasActiveInnerMode: markup.isActive || tools.grab.state !== 'idle',
    onExitFullscreen
  })
  return {
    ...tools,
    toolSwitch,
    elementTools: { ...tools.elementTools, onStartIntent: toolSwitch.toggleTool },
    markup,
    handleAnnotationViewportMessage: tools.viewportBridge.handleViewportMessage,
    resetBrowserOverlayViewport: tools.viewportBridge.resetOverlayViewport
  }
}
