import { useBrowserAnnotationSendShortcut } from '../delivery/use-browser-annotation-send-shortcut'
import { useBrowserAnnotateToolSwitch } from './use-browser-annotate-tool-switch'
import { browserPageDocumentIdentity } from './browser-page-document-identity'
import { useBrowserGrabShortcuts } from '../use-browser-grab-shortcuts'

type ToolSwitchArgs = Parameters<typeof useBrowserAnnotateToolSwitch>[0]
type ShortcutArgs = Parameters<typeof useBrowserGrabShortcuts>[0]

/** A browser page's annotate tools: the palette's tool switch and the keys that drive it. */
export function useBrowserPageAnnotateTools({
  grab,
  annotationSend,
  grabAnnotations,
  markup,
  browserTab,
  documentGeneration,
  isBlankTab,
  isActive,
  workspaceId,
  chromeShortcutScope,
  canPickElements,
  toolTargetId,
  documentKey,
  documentReady,
  shortcutsEnabled = true,
  drawCapture
}: {
  annotationSend: Parameters<typeof useBrowserAnnotationSendShortcut>[1]
  grab: ToolSwitchArgs['grab']
  grabAnnotations: {
    grabIntent: ToolSwitchArgs['grabIntent']
    startGrabIntent: ToolSwitchArgs['startGrabIntent']
    cancelPendingBrowserCapture: ToolSwitchArgs['cancelPendingBrowserCapture']
    handleGrabActionShortcut: ShortcutArgs['handleGrabActionShortcut']
    selectedPayloads?: readonly unknown[]
    pendingAnnotationPayload?: unknown
    handleCopySelectedElements?: ShortcutArgs['onCopySelection']
    handleCutSelectedElements?: ShortcutArgs['onCutSelection']
    handleNavigateGrabSelection?: ShortcutArgs['onNavigateSelection']
  }
  markup: ToolSwitchArgs['markup']
  browserTab: { id: string; loading: boolean; loadError?: unknown }
  documentGeneration: number
  isBlankTab: boolean
  isActive: boolean
  workspaceId: ShortcutArgs['workspaceId']
  chromeShortcutScope: ShortcutArgs['chromeShortcutScope']
  canPickElements?: boolean
  toolTargetId?: string
  documentKey?: string
  documentReady?: boolean
  shortcutsEnabled?: boolean
  drawCapture?: ToolSwitchArgs['drawCapture']
}): ReturnType<typeof useBrowserAnnotateToolSwitch> {
  const resolvedCanPickElements = canPickElements ?? (!isBlankTab && !browserTab.loadError)
  const resolvedToolTargetId = toolTargetId ?? browserTab.id
  const defaultIdentity = browserPageDocumentIdentity(browserTab, documentGeneration)
  const toolSwitch = useBrowserAnnotateToolSwitch({
    grab,
    grabIntent: grabAnnotations.grabIntent,
    startGrabIntent: grabAnnotations.startGrabIntent,
    cancelPendingBrowserCapture: grabAnnotations.cancelPendingBrowserCapture,
    markup,
    canPickElements: resolvedCanPickElements,
    toolTargetId: resolvedToolTargetId,
    documentKey: documentKey ?? defaultIdentity.documentKey,
    documentReady: documentReady ?? defaultIdentity.documentReady,
    drawCapture
  })
  useBrowserAnnotationSendShortcut(
    browserTab.id,
    annotationSend,
    shortcutsEnabled && toolSwitch.activeTool !== null,
    isActive ? { workspaceId, chromeShortcutScope } : undefined
  )
  useBrowserGrabShortcuts({
    enabled: shortcutsEnabled && resolvedToolTargetId !== '',
    transport: grab.transport,
    browserTabId: resolvedToolTargetId,
    workspaceId,
    chromeShortcutScope,
    markupIsActive: markup.isActive,
    toolsDisabled: !resolvedCanPickElements,
    startGrabIntent: toolSwitch.toggleTool,
    handleGrabActionShortcut: grabAnnotations.handleGrabActionShortcut,
    hasSelectedElements:
      (grabAnnotations.selectedPayloads?.length ?? 0) > 0 ||
      Boolean(grabAnnotations.pendingAnnotationPayload),
    onCopySelection: grabAnnotations.handleCopySelectedElements,
    onCutSelection: grabAnnotations.handleCutSelectedElements,
    onNavigateSelection: grabAnnotations.handleNavigateGrabSelection,
    grabIsInteractive: grab.state !== 'idle' && grab.state !== 'error',
    palette: {
      isActive,
      active: toolSwitch.activeTool !== null,
      onToolKey: toolSwitch.selectToolByKey
    }
  })
  return toolSwitch
}
