import { requestBackgroundTerminalWorktreeMount } from '@/components/terminal/workspace-mounting/background-terminal-worktree-mount'
import { resolveTerminalWorktreeRoute } from '@/lib/workspace/ownership/terminal-worktree-route'
import { insertUnifiedTabAfterAnchor } from '@/lib/workspace/tabs/unified-tab-anchor-insertion'
import { translate } from '@/i18n/i18n'
import { revealWorkspaceSurface } from '@/lib/workspace/activation/workspace-surface-reveal'
import { useAppStore } from '../../../store/index'
import { ORCA_LAYOUT_OWNER_IS_MAIN } from '../../../../../shared/workspace-layout/layout-owner-switch'
import { focusTerminalInitiatedTab, resolveTerminalPresentation } from './terminal-command-state'

export function registerTerminalRequestIpcBridge(unsubs: (() => void)[]): void {
  unsubs.push(
    window.api.ui.onRequestTerminalCreate((data) => {
      try {
        const store = useAppStore.getState()
        const worktreeId = data.worktreeId ?? store.activeWorktreeId
        if (!worktreeId) {
          window.api.ui.replyTerminalCreate({
            requestId: data.requestId,
            error: translate('auto.hooks.useIpcEvents.f000b2ff76', 'No active worktree')
          })
          return
        }
        const worktreeRoute = resolveTerminalWorktreeRoute(store, worktreeId)
        if (!worktreeRoute) {
          window.api.ui.replyTerminalCreate({
            requestId: data.requestId,
            error: translate(
              'auto.hooks.useIpcEvents.unresolvedTerminalWorktreeOwner',
              'Terminal creation is unavailable because the worktree owner could not be resolved'
            )
          })
          return
        }
        // Why: runtime-session requests are host-owned tabs materialized by this renderer, not ordinary local creates.
        if (worktreeRoute.runtimeEnvironmentId && data.source !== 'runtime-session') {
          window.api.ui.replyTerminalCreate({
            requestId: data.requestId,
            error: translate(
              'auto.hooks.useIpcEvents.7a64b31991',
              'Local terminal creation is unavailable while a remote runtime is active'
            )
          })
          return
        }
        const terminalPresentation = resolveTerminalPresentation(data)
        const shouldActivate = terminalPresentation === 'focused'
        const shouldSurfaceOwner =
          terminalPresentation !== 'background' && data.surfaceOwner !== false
        // Why: the paired launch client already resolved the mode, so its choice wins over the host renderer's local default.
        const tabOptions = data.launchAgent
          ? {
              ...(shouldActivate ? {} : { activate: false, recordInteraction: false }),
              launchAgent: data.launchAgent,
              ...(data.viewMode ? { viewMode: data.viewMode } : {}),
              ...(data.cwd ? { startupCwd: data.cwd } : {})
            }
          : shouldActivate
            ? data.cwd
              ? { startupCwd: data.cwd }
              : undefined
            : {
                activate: false,
                recordInteraction: false,
                ...(data.cwd ? { startupCwd: data.cwd } : {})
              }
        // Why beyond command: a paired viewer's plain terminal carries only spawn env (#39852).
        const pendingStartup =
          data.command ||
          data.env ||
          data.envToDelete ||
          data.launchConfig ||
          data.resumeProviderSession
            ? {
                ...(data.command ? { command: data.command } : {}),
                ...(data.env ? { env: data.env } : {}),
                ...(data.envToDelete ? { envToDelete: data.envToDelete } : {}),
                ...(data.launchConfig ? { launchConfig: data.launchConfig } : {}),
                ...(data.resumeProviderSession
                  ? { resumeProviderSession: data.resumeProviderSession }
                  : {}),
                ...(data.launchToken ? { launchToken: data.launchToken } : {}),
                ...(data.launchAgent ? { launchAgent: data.launchAgent } : {}),
                ...(data.trustWorktreeId ? { trustWorktreeId: data.trustWorktreeId } : {}),
                ...(data.startupCommandDelivery
                  ? { startupCommandDelivery: data.startupCommandDelivery }
                  : {})
              }
            : undefined
        const createOptions =
          tabOptions ||
          pendingStartup ||
          data.parentSessionId ||
          data.parentSessionTitle ||
          data.parentSessionKeepOpen ||
          (ORCA_LAYOUT_OWNER_IS_MAIN && data.afterTabId)
            ? {
                ...tabOptions,
                ...(data.parentSessionId ? { parentSessionId: data.parentSessionId } : {}),
                ...(data.parentSessionTitle ? { parentSessionTitle: data.parentSessionTitle } : {}),
                ...(data.parentSessionKeepOpen ? { parentSessionKeepOpen: true as const } : {}),
                ...(pendingStartup ? { pendingStartup } : {}),
                ...(ORCA_LAYOUT_OWNER_IS_MAIN && data.afterTabId
                  ? { afterTabId: data.afterTabId }
                  : {})
              }
            : undefined
        const tab = store.createTab(
          worktreeId,
          data.targetGroupId,
          data.shellOverride,
          createOptions
        )
        if (!shouldActivate) {
          // Why: renderer-backed Codex startup must mount its new TerminalPane without switching UI or connecting every saved tab.
          requestBackgroundTerminalWorktreeMount({ worktreeId, tabIds: [tab.id] })
        }
        if (!ORCA_LAYOUT_OWNER_IS_MAIN && data.afterTabId) {
          const createdUnifiedTabId = useAppStore
            .getState()
            .unifiedTabsByWorktree[worktreeId]?.find((item) => item.entityId === tab.id)?.id
          if (createdUnifiedTabId) {
            insertUnifiedTabAfterAnchor(worktreeId, createdUnifiedTabId, data.afterTabId)
          }
        }
        if (shouldActivate) {
          // After the tab lands: activating prunes the workspace's empty groups, the requested one too.
          revealWorkspaceSurface(store, worktreeId, [tab.id])
          store.setActiveTabType('terminal', worktreeId)
          store.setActiveTab(tab.id)
        } else if (shouldSurfaceOwner) {
          store.revealWorktreeInSidebar(worktreeId)
        }
        if (shouldSurfaceOwner) {
          focusTerminalInitiatedTab(tab.id, undefined, worktreeId)
        }
        if (data.title) {
          store.setTabCustomTitle(tab.id, data.title, { recordInteraction: false })
        }
        window.api.ui.replyTerminalCreate({
          requestId: data.requestId,
          tabId: tab.id,
          title: data.title ?? tab.title
        })
      } catch (err) {
        window.api.ui.replyTerminalCreate({
          requestId: data.requestId,
          error: err instanceof Error ? err.message : 'Terminal creation failed'
        })
      }
    })
  )
}
