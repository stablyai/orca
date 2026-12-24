import { useEffect, useRef, type ReactNode } from 'react'
import { requestBrowserFocus } from '@/components/browser-pane/host-guest/input/browser-focus'
import { returnFocusFromBody } from '@/components/languages/focus-return'
import { requestNativeChatComposerFocus } from '@/components/native-chat/composer/focus/native-chat-composer-focus-intent'
import { dismissVisibleSparsePresetEditor } from '@/components/sparse/sparse-preset-draft'
import { activePaneIsCoveredByNativeChat } from '@/components/terminal-pane/chat/native-chat-covered-pane'
import { Dialog, DialogContent } from '@/components/ui/dialog'
import { onWorkspaceActivation } from '@/lib/workspace/activation/workspace-activation-signal'
import { queueWorkspaceActivationTerminalFocus } from '@/lib/workspace/activation/workspace-activation-terminal-focus'
import { getWorkspaceComposerInitialFocusTarget } from '@/lib/workspace/creation/workspace-composer-initial-focus'
import { findRegisteredTerminalTab } from '@/runtime/hosted-terminals/mounted-surfaces/mounted-terminal-tab-registry'
import { useAppStore } from '@/store/index'

/** Opening a workspace moves focus into it, but nothing does for the one already on screen. */
function focusReopenedWorkspace(opener: HTMLElement | null | undefined): void {
  const {
    activeBrowserTabId,
    activeTabType,
    activeWorktreeId,
    browserTabsByWorktree,
    getActiveTab
  } = useAppStore.getState()
  if (opener?.checkVisibility()) {
    returnFocusFromBody(opener)
  } else if (activeWorktreeId && activeTabType === 'browser') {
    const tab = browserTabsByWorktree[activeWorktreeId]?.find(({ id }) => id === activeBrowserTabId)
    if (tab?.activePageId) {
      requestBrowserFocus({ pageId: tab.activePageId, target: 'webview' })
    }
  } else if (activeWorktreeId) {
    const tab = getActiveTab(activeWorktreeId)
    const terminal = tab && findRegisteredTerminalTab(tab.id, activeWorktreeId)?.tab.getManager()
    const showsChat =
      activeTabType === 'agent-session' || (terminal && activePaneIsCoveredByNativeChat(terminal))
    if (tab && showsChat) {
      requestNativeChatComposerFocus(tab.id)
    } else {
      // Skips editors and simulators, which get no focus when their workspace opens either.
      queueWorkspaceActivationTerminalFocus(activeWorktreeId, { primaryTabId: null })
    }
  }
}

export function NewWorkspaceComposerDialog({
  opener,
  onDismiss,
  wasDismissed,
  children
}: {
  opener: HTMLElement | null | undefined
  onDismiss: () => void
  wasDismissed: () => boolean
  children: ReactNode
}): React.JSX.Element {
  const dialogRef = useRef<HTMLDivElement>(null)
  const reopenedRef = useRef(false)

  // Reopening the workspace on screen changes no selection, so listen for the activation itself.
  useEffect(() => {
    let shownWorktreeId = useAppStore.getState().activeWorktreeId
    return onWorkspaceActivation(() => {
      const { activeWorktreeId } = useAppStore.getState()
      reopenedRef.current = activeWorktreeId === shownWorktreeId
      shownWorktreeId = activeWorktreeId
    })
  }, [])

  return (
    <Dialog open onOpenChange={(open) => !open && onDismiss()}>
      <DialogContent
        ref={dialogRef}
        className="flex max-h-[min(85vh,720px)] flex-col overflow-hidden sm:max-w-lg"
        onEscapeKeyDown={(event) => {
          if (dismissVisibleSparsePresetEditor(dialogRef.current)) {
            event.preventDefault()
          }
        }}
        onOpenAutoFocus={(event) => {
          // Override Radix’s first-tabbable close button with the name/source field for immediate typing.
          event.preventDefault()
          const content = event.currentTarget as HTMLElement
          getWorkspaceComposerInitialFocusTarget(content)?.focus({ preventScroll: true })
        }}
        onCloseAutoFocus={() => {
          if (wasDismissed()) {
            returnFocusFromBody(opener)
          } else if (reopenedRef.current) {
            focusReopenedWorkspace(opener)
          }
        }}
      >
        {children}
      </DialogContent>
    </Dialog>
  )
}
