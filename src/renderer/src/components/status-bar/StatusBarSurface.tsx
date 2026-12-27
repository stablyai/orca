import { useAppStoreFields } from '@/store/use-app-store-keys'
import { withShortcutHint } from '@/lib/keyboard/with-shortcut-hint'
import { PanelsTopLeft } from 'lucide-react'
import React, { useEffect, useState } from 'react'
import { lazyWithPreload } from '@/app-shell/startup/lazy-with-retry'
import { RecoverableRenderErrorBoundary } from '@/components/error-boundaries/RecoverableRenderErrorBoundary'
import { useLatestHandler } from '@/lib/use-latest-handler'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useTranslate } from '@/i18n/use-translate'
import { shouldOpenStatusBarContextMenu } from './composition/status-bar-context-menu-policy'
import { CaffeinateStatusSegment } from './CaffeinateStatusSegment'
import { PluginStatusBarItems } from './plugins/PluginStatusBarItems'
import { StatusBarAttentionPill } from './attention/StatusBarAttentionPill'
import { WorkspaceCleanupStatusChip } from '../workspace-cleanup/removal/run/WorkspaceCleanupStatusChip'
import { TOGGLE_FLOATING_TERMINAL_EVENT } from '@/store/workspaces/floating/floating-workspace-open-intent'
import { FloatingTerminalIconContextMenu } from '@/components/floating-terminal/trigger/FloatingTerminalIconContextMenu'
import { CLOSE_ALL_CONTEXT_MENUS_EVENT } from '@/lib/overlay-interaction/close-all-context-menus'
import { useStatusBarController } from './composition/use-status-bar-controller'
import { StatusBarUsageArea } from './StatusBarUsageArea'
import { usePublishStatusBarUsageView } from './usage/status-bar-usage-view'
import { attachSidewaysWheel } from '../tab-bar/strip/tab-strip-scroll-metrics'
import { isPairedWebClientWindow } from '@/app-shell/chrome/desktop-window-chrome'
import { GitBlameStatusSegment } from './GitBlameStatusSegment'

const PetStatusSegment = lazyWithPreload(() =>
  import('./PetStatusSegment').then((module) => ({ default: module.PetStatusSegment }))
)
const ResourceUsageStatusSegment = lazyWithPreload(() =>
  import('./resources/ResourceUsageStatusSegment').then((module) => ({
    default: module.ResourceUsageStatusSegment
  }))
)
// The right-click menu loads on first hover or focus of the bar, before the click that opens it.
const StatusBarVisibilityMenu = lazyWithPreload(() =>
  import('./composition/StatusBarVisibilityMenu').then((module) => ({
    default: module.StatusBarVisibilityMenu
  }))
)
const preloadVisibilityMenu = (): void => StatusBarVisibilityMenu.preload()
const PortsStatusSegment = lazyWithPreload(() =>
  import('./host-connections/PortsStatusSegment').then((module) => ({
    default: module.PortsStatusSegment
  }))
)
const HostUsageStatusSegment = lazyWithPreload(() =>
  import('./host-usage/HostUsageStatusSegment').then((module) => ({
    default: module.HostUsageStatusSegment
  }))
)
const LowDiskStatusSegment = lazyWithPreload(() =>
  import('./workspace-storage/reclaim/LowDiskStatusSegment').then((module) => ({
    default: module.LowDiskStatusSegment
  }))
)
const SpaceReclaimDialogHost = lazyWithPreload(() =>
  import('./workspace-storage/reclaim/SpaceReclaimDialogHost').then((module) => ({
    default: module.SpaceReclaimDialogHost
  }))
)
const SshStatusSegment = lazyWithPreload(() =>
  import('./host-connections/SshStatusSegment').then((module) => ({
    default: module.SshStatusSegment
  }))
)

function RemoteHostStatus(): React.JSX.Element | null {
  const hasHosts = useAppStoreFields(
    ['sshTargetLabels', 'runtimeEnvironments'],
    ({ sshTargetLabels, runtimeEnvironments }) =>
      sshTargetLabels.size > 0 || runtimeEnvironments.length > 0
  )
  return hasHosts ? <SshStatusSegment.WithFallback fallback={null} /> : null
}

/** Lets a click elsewhere or Escape cancel the menu before it has loaded. */
function PendingMenuDismissal({ onDismiss }: { onDismiss: () => void }): null {
  const dismiss = useLatestHandler(onDismiss)
  useEffect(() => {
    const dismissOnEscape = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') {
        dismiss()
      }
    }
    document.addEventListener('pointerdown', dismiss, true)
    document.addEventListener('keydown', dismissOnEscape, true)
    return () => {
      document.removeEventListener('pointerdown', dismiss, true)
      document.removeEventListener('keydown', dismissOnEscape, true)
    }
  }, [dismiss])
  return null
}

export type StatusBarProps = {
  floatingTerminalOpen: boolean
}

export function StatusBarSurface({
  floatingTerminalOpen
}: StatusBarProps): React.JSX.Element | null {
  const t = useTranslate()
  const controller = useStatusBarController(floatingTerminalOpen)
  usePublishStatusBarUsageView(controller)
  // Mounted from the first open on, so the menu keeps its close animation and focus return.
  const [menuMounted, setMenuMounted] = useState(false)
  // Each right-click retries a menu whose load failed.
  const [menuRequest, setMenuRequest] = useState(0)
  if (!controller) {
    return null
  }
  if (controller.menuOpen && !menuMounted) {
    setMenuMounted(true)
  }
  const {
    floatingTerminalActionLabel,
    floatingTerminalShortcut,
    petEnabled,
    setMenuOpen,
    setMenuPoint,
    showFloatingTerminalToggle,
    showFloatingWorkspaceAttentionDot,
    showGitBlame,
    showHostUsage,
    showPorts,
    showResourceUsage,
    showSsh
  } = controller
  return (
    <div
      data-orca-status-bar=""
      // Why: one line at any width. overflow-clip (not hidden) so focus can't scroll the bar; the clip margin spares focus rings and badge dots.
      // bg-shell-frame: the bar continues the shell frame below the pane card, with or without the rail (AppWorkspaceShell).
      className="flex items-center h-6 min-h-[24px] px-3.5 gap-4 overflow-clip [overflow-clip-margin:3px] whitespace-nowrap bg-shell-frame text-xs select-none shrink-0 relative"
      onPointerEnter={preloadVisibilityMenu}
      onFocusCapture={preloadVisibilityMenu}
      onContextMenuCapture={(event) => {
        if (!shouldOpenStatusBarContextMenu(event.target)) {
          return
        }
        // Close peer menus and anchor at the cursor so repeated right-clicks reposition the menu.
        event.preventDefault()
        window.dispatchEvent(new Event(CLOSE_ALL_CONTEXT_MENUS_EVENT))
        const bounds = event.currentTarget.getBoundingClientRect()
        setMenuPoint({ x: event.clientX - bounds.left, y: event.clientY - bounds.top })
        setMenuRequest((request) => request + 1)
        setMenuOpen(true)
      }}
    >
      {!isPairedWebClientWindow() ? <PluginStatusBarItems alignment="left" /> : null}
      <StatusBarUsageArea view={controller} menu={controller} />

      {/* Why: attention segments shrink only after usage reaches its minimum, then scroll instead of
          compressing; the row's padding keeps edge badges and focus rings inside the scroll box. */}
      <div
        ref={attachSidewaysWheel}
        className="-mx-1 flex min-w-0 items-center self-stretch overflow-x-auto scrollbar-none"
      >
        <div className="flex w-max items-center gap-3 px-1">
          {!isPairedWebClientWindow() ? (
            <>
              <PluginStatusBarItems alignment="right" />
              <CaffeinateStatusSegment />
            </>
          ) : null}
          {showGitBlame ? <GitBlameStatusSegment /> : null}
          {petEnabled ? <PetStatusSegment.WithFallback fallback={null} /> : null}
          {!isPairedWebClientWindow() ? (
            <>
              <LowDiskStatusSegment.WithFallback fallback={null} />
              <SpaceReclaimDialogHost.WithFallback fallback={null} />
            </>
          ) : null}
          {showHostUsage ? <HostUsageStatusSegment.WithFallback fallback={null} /> : null}
          {showResourceUsage ? <ResourceUsageStatusSegment.WithFallback fallback={null} /> : null}
          {showPorts ? <PortsStatusSegment.WithFallback fallback={null} /> : null}
          {showSsh ? <RemoteHostStatus /> : null}
          {showFloatingTerminalToggle && (
            <FloatingTerminalIconContextMenu currentLocation="status-bar" className="relative">
              <Tooltip>
                <TooltipTrigger asChild>
                  <button
                    type="button"
                    className="relative inline-flex size-5 cursor-pointer items-center justify-center rounded border border-border bg-secondary text-secondary-foreground shadow-xs transition-colors hover:bg-accent hover:text-accent-foreground"
                    aria-label={
                      showFloatingWorkspaceAttentionDot
                        ? t(
                            'auto.components.status.bar.StatusBar.floatingTerminalNewActivity',
                            '{{label}}, new activity',
                            { label: floatingTerminalActionLabel }
                          )
                        : floatingTerminalActionLabel
                    }
                    onClick={() => {
                      window.dispatchEvent(new CustomEvent(TOGGLE_FLOATING_TERMINAL_EVENT))
                    }}
                  >
                    <PanelsTopLeft className="size-3.5" />
                    {showFloatingWorkspaceAttentionDot ? (
                      // Why: amber = Orca's "needs attention" convention; ring matches the fill so the dot reads on the icon.
                      <span
                        aria-hidden
                        data-floating-terminal-attention
                        className="pointer-events-none absolute right-0.5 top-0.5 size-1.5 rounded-full bg-amber-500 ring-1 ring-secondary"
                      />
                    ) : null}
                  </button>
                </TooltipTrigger>
                <TooltipContent side="top" sideOffset={6}>
                  {withShortcutHint(floatingTerminalActionLabel, floatingTerminalShortcut)}
                </TooltipContent>
              </Tooltip>
            </FloatingTerminalIconContextMenu>
          )}
        </div>
      </div>

      {/* Why outside the scrolling strip: cleanup progress, resume and updates must stay in view at any width. */}
      <WorkspaceCleanupStatusChip />
      <StatusBarAttentionPill />

      {menuMounted ? (
        <RecoverableRenderErrorBoundary
          boundaryId="status-bar.visibility-menu"
          surface="overlay"
          resetKey={menuRequest}
          fallback={() => null}
        >
          <StatusBarVisibilityMenu.WithFallback
            recoveryEnabled={controller.menuOpen}
            fallback={<PendingMenuDismissal onDismiss={() => setMenuOpen(false)} />}
            controller={controller}
          />
        </RecoverableRenderErrorBoundary>
      ) : null}
    </div>
  )
}
