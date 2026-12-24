import type React from 'react'
import { Suspense, useEffect } from 'react'
import { lazyWithRetry as lazy } from '@/app-shell/startup/lazy-with-retry'
import { TerminalWorkbenchContainer } from '@/components/terminal/workbench/TerminalWorkbenchContainer'
import { withTerminalWebglPrime } from '@/lib/pane-manager/terminal-rendering/terminal-webgl-chunk-prime'
import type { AppChromeLayout } from '../../app-shell/chrome/use-app-chrome-layout'
import type { FloatingWorkspacePanelState } from '../floating-terminal/workspace/use-floating-workspace-panel'
import { QuiboShell } from './QuiboShell'
import { installOrcaAnnouncementsHold } from './orca-announcements-hold'
import { installSameBuildCheck } from './quibo-same-build'
import { installUnusedSshConfigHostsHold } from './unused-ssh-config-hosts'

export { shouldUseQuiboShell } from './quibo-shell-mode'

const AutomationsPage = lazy(() => import('../automations/AutomationsPage'))
const Settings = lazy(() => import('../settings/Settings'))
const Terminal = lazy(withTerminalWebglPrime(() => import('../terminal/workbench/Terminal')))

type QuiboWorkspaceHostProps = {
  layout: AppChromeLayout
  shouldMountRightSidebar: boolean
  floatingWorkspace: FloatingWorkspacePanelState
  onToggleFloating: () => void
}

export function QuiboWorkspaceHost(_props: QuiboWorkspaceHostProps): React.JSX.Element {
  useEffect(installOrcaAnnouncementsHold, [])
  useEffect(installSameBuildCheck, [])
  useEffect(installUnusedSshConfigHostsHold, [])
  const renderTerminalSlot = (isVisible: boolean): React.JSX.Element => (
    <TerminalWorkbenchContainer isVisible={isVisible}>
      <Suspense fallback={null}>
        <Terminal />
      </Suspense>
    </TerminalWorkbenchContainer>
  )
  const automationsSlot = (
    <Suspense fallback={null}>
      <AutomationsPage />
    </Suspense>
  )
  const settingsSlot = (
    <Suspense fallback={null}>
      <Settings />
    </Suspense>
  )

  return (
    <QuiboShell
      renderTerminalSlot={renderTerminalSlot}
      automationsSlot={automationsSlot}
      settingsSlot={settingsSlot}
    />
  )
}
