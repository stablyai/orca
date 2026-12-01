import { useCallback, useEffect } from 'react'
import { useAppStore } from '@/store/index'
import { findPage, findWorkspace } from '@/store/slices/browser/pages/browser-page-records'
import { useAppMenuPaste } from '@/hooks/clipboard/menu/useAppMenuPaste'
import { useAppMenuSelectionActions } from '@/hooks/app-commands/useAppMenuSelectionActions'
import { ConfirmationDialogProvider } from '../../dismiss/confirmation/confirmation-dialog'
import { BrowserPagePrompts } from '../page-prompts/browser-page-prompts'
import { Toaster } from '@/components/ui/sonner'
import { TooltipProvider } from '@/components/ui/tooltip'
import { useDashboardPopoutCloseShortcut } from '../../dashboard-popout/use-dashboard-popout-close-shortcut'
import { registerBrowserOverlaySlotViewport } from '../host-guest/viewport/browser-page-viewport'
import { BrowserPagePane } from '../assemble-chrome/browser-page-pane'
import { applyBrowserPopoutSnapshot } from './browser-popout-store'

/** One page in a window of its own, mirroring the page record the main renderer owns. */
export function BrowserPopoutRoot({ pageId }: { pageId: string }): React.JSX.Element {
  // The popout has no App shell to translate Edit-menu IPC or route the close-tab chord.
  useAppMenuPaste()
  useAppMenuSelectionActions()
  useDashboardPopoutCloseShortcut()
  const page = useAppStore((s) => findPage(s.browserPagesByWorkspace, pageId))
  const workspace = useAppStore((s) =>
    page ? findWorkspace(s.browserTabsByWorktree, page.workspaceId) : null
  )
  const updateBrowserPageState = useAppStore((s) => s.updateBrowserPageState)
  const setBrowserPageUrl = useAppStore((s) => s.setBrowserPageUrl)

  useEffect(() => {
    const api = window.api.browserPopout
    if (!api) {
      return
    }
    const offState = api.onState((snapshot) => {
      if (snapshot.pageId === pageId) {
        applyBrowserPopoutSnapshot(snapshot)
      }
    })
    // A close-tab chord typed into the guest is forwarded by main like in the main window.
    const offClose = window.api.ui.onCloseActiveTab(() => window.close())
    void api.requestState()
    return () => {
      offState()
      offClose()
    }
  }, [pageId])

  const workspaceId = workspace?.id ?? null
  const setSlotViewport = useCallback(
    (node: HTMLDivElement | null): void => {
      if (workspaceId) {
        registerBrowserOverlaySlotViewport(workspaceId, node)
      }
    },
    [workspaceId]
  )

  return (
    <TooltipProvider>
      <ConfirmationDialogProvider>
        {/* Main routes a guest's alert/confirm/auth/permission prompts to its owning renderer: this one. */}
        <BrowserPagePrompts />
        <div className="app-layout">
          {page && workspace ? (
            <div
              data-browser-overlay-tab-id={workspace.id}
              className="relative flex min-h-0 flex-1 flex-col overflow-clip bg-background"
            >
              <div ref={setSlotViewport} className="absolute inset-0 flex min-h-0 flex-col" />
              <BrowserPagePane
                browserTab={page}
                workspaceId={workspace.id}
                worktreeId={page.worktreeId}
                sessionProfileId={workspace.sessionProfileId ?? null}
                sessionPartition={workspace.sessionPartition ?? null}
                isActive
                chromeShortcutScope="owned-target"
                isAutomationVisible={false}
                isMobileDriven={false}
                isRemotelyViewed={false}
                isMountAdmitted
                inputLocked={false}
                onUpdatePageState={updateBrowserPageState}
                onSetUrl={setBrowserPageUrl}
              />
            </div>
          ) : null}
        </div>
      </ConfirmationDialogProvider>
      <Toaster closeButton toastOptions={{ className: 'font-sans text-sm' }} />
    </TooltipProvider>
  )
}
