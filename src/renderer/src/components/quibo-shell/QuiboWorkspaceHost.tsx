import type React from 'react'
import { Suspense } from 'react'
import { lazyWithRetry as lazy } from '@/app-shell/startup/lazy-with-retry'
import { withTerminalWebglPrime } from '@/lib/pane-manager/terminal-rendering/terminal-webgl-chunk-prime'
import { RightSidebar } from '@/components/right-sidebar/right-sidebar-preload'
import { RecoverableRenderErrorBoundary } from '../error-boundaries/RecoverableRenderErrorBoundary'
import { TerminalWorkbenchContainer } from '../terminal/workbench/TerminalWorkbenchContainer'
import { FloatingTerminalToggleButton } from '../floating-terminal/trigger/FloatingTerminalToggleButton'
import { BotDialogMounts, RightSidebarLazyHost } from '@/app-shell/AppWorkspaceShellLazyHosts'
import type { AppChromeLayout } from '@/app-shell/chrome/use-app-chrome-layout'
import type { FloatingWorkspacePanelState } from '../floating-terminal/workspace/use-floating-workspace-panel'
import { QuiboShell } from './QuiboShell'

const AutomationsPage = lazy(() => import('../automations/AutomationsPage'))
const Settings = lazy(() => import('../settings/Settings'))
const Terminal = lazy(withTerminalWebglPrime(() => import('../terminal/workbench/Terminal')))

export function shouldUseQuiboShell(capturingPluginShot: boolean): boolean {
  return (
    typeof window !== 'undefined' &&
    window.localStorage?.getItem('quibo.legacyLayout') !== '1' &&
    !capturingPluginShot
  )
}

export function QuiboWorkspaceHost({
  layout,
  shouldMountRightSidebar,
  floatingWorkspace,
  onToggleFloating
}: {
  layout: AppChromeLayout
  shouldMountRightSidebar: boolean
  floatingWorkspace: FloatingWorkspacePanelState
  onToggleFloating: () => void
}): React.JSX.Element {
  return (
    <RecoverableRenderErrorBoundary
      boundaryId="app.workspace-shell"
      surface="workspace-shell"
      resetKey="quibo-shell"
      title="The workspace shell hit an error."
      description="Retry the page or navigate to another Quibo surface."
    >
      <QuiboShell
        terminalSlot={
          <TerminalWorkbenchContainer isVisible>
            <Suspense fallback={null}>
              <Terminal />
            </Suspense>
          </TerminalWorkbenchContainer>
        }
        automationsSlot={
          <Suspense fallback={null}>
            <AutomationsPage />
          </Suspense>
        }
        settingsSlot={
          <Suspense fallback={null}>
            <Settings />
          </Suspense>
        }
      />
      {shouldMountRightSidebar ? (
        <RightSidebarLazyHost layout={layout}>
          <RightSidebar />
        </RightSidebarLazyHost>
      ) : null}
      <BotDialogMounts />
      {floatingWorkspace.showToggleButton &&
      (layout.activeView !== 'settings' || floatingWorkspace.open) ? (
        <FloatingTerminalToggleButton open={floatingWorkspace.open} onToggle={onToggleFloating} />
      ) : null}
    </RecoverableRenderErrorBoundary>
  )
}
