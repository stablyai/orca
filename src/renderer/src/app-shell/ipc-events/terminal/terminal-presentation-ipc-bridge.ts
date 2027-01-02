import { presentAgentLaunchTab } from '@/lib/agent-session/launch/pane/agent-launch-tab-presentation'
import { requestBackgroundTerminalWorktreeMount } from '@/store/terminals/mounting/background-terminal-worktree-mount'
import { hasRegisteredRuntimeTerminalTab } from '@/runtime/hosted-terminals/mounted-surfaces/mounted-terminal-tab-registry'
import { resolveTerminalTabPtyOwnership } from '@/lib/workspace/tabs/terminal-tab-for-pty-id'
import {
  dispatchTerminalPaneSplitRequest,
  queueTerminalPaneSplitRequest
} from '@/components/terminal-pane/layout/split/terminal-pane-split-request-routing'
import type { SplitTerminalPaneDetail } from '@/constants/terminal'
import { singlePaneLayoutSnapshot } from '@/store/terminals/layout/terminal-single-pane-layout'
import { verifyTerminalRevealIdentity } from '@/lib/workspace/tabs/terminal-reveal-identity'
import { insertUnifiedTabAfterAnchor } from '@/lib/workspace/tabs/unified-tab-anchor-insertion'
import { tryMakePaneKey } from '@/hooks/ipc-events/agent-status/agent-status-routing'
import { registerLaunchRecipe } from './launch-recipe-registration'
import { wasAgentLaunchPaneClosedByUser } from '@/lib/agent-session/launch/pane/agent-launch-pane-closes'
import { revealWorkspaceSurface } from '@/lib/workspace/activation/workspace-surface-reveal'
import { useAppStore } from '@/store/index'
import {
  activateExistingLeafInLayout,
  addSplitLeafToLayout,
  focusTerminalInitiatedTab,
  resolveTerminalPresentation
} from '@/hooks/ipc-events/terminal/terminal-command-state'

type CreateRequest = Parameters<Parameters<typeof window.api.ui.onCreateTerminal>[0]>[0]
type Store = ReturnType<typeof useAppStore.getState>
type BoundPane = { tabId: string; leafId: string; ptyId: string }

/** How much of what the user sees the request may change; a launch viewer decides that itself. */
function visibilityOf(request: CreateRequest) {
  const presentation = resolveTerminalPresentation(request)
  const hasViewer = request.agentLaunchViewer !== undefined
  const background = presentation === 'background'
  return {
    background,
    activate: !hasViewer && presentation === 'focused',
    surfaceOwner: !hasViewer && !background && request.surfaceOwner !== false
  }
}
type Visibility = ReturnType<typeof visibilityOf>

function startupOf(request: CreateRequest) {
  const { command, env, launchConfig, resumeProviderSession, launchToken, launchAgent } = request
  return command
    ? {
        command,
        ...(env ? { env } : {}),
        ...(launchConfig ? { launchConfig } : {}),
        ...(resumeProviderSession ? { resumeProviderSession } : {}),
        ...(launchToken ? { launchToken } : {}),
        ...(launchAgent ? { launchAgent } : {})
      }
    : undefined
}

/** The tab already showing the PTY, else the one the request names. */
function tabToReuse(store: Store, { worktreeId, ptyId, tabId }: CreateRequest) {
  const tabs = store.tabsByWorktree[worktreeId] ?? []
  // Mobile-revealed splits may exist only in persisted layout before mount; recognize them to avoid duplicate tabs (#10486).
  const ownership = ptyId
    ? resolveTerminalTabPtyOwnership(
        store,
        worktreeId,
        ptyId,
        tabId !== undefined ? { preferTabId: tabId } : {}
      )
    : undefined
  const owner =
    ownership?.kind === 'owned' ? tabs.find((tab) => tab.id === ownership.tabId) : undefined
  // Reuse main’s frame-drawn tab even if stale records make legacy ownership ambiguous.
  return owner ?? tabs.find((tab) => tab.id === tabId)
}

function newTabOptions(
  request: CreateRequest,
  visibility: Visibility,
  startup: ReturnType<typeof startupOf>
): Parameters<Store['createTab']>[3] {
  const { ptyId, tabId, leafId, cwd, afterTabId, launchAgent, viewMode, agentLaunchViewer } =
    request
  const placement = {
    ...(cwd ? { startupCwd: cwd } : {}),
    ...(afterTabId ? { afterTabId } : {})
  }
  if (!ptyId) {
    return {
      ...placement,
      ...(visibility.activate ? {} : { activate: false, recordInteraction: false }),
      // A new tab with no terminal yet takes its startup with it: its first start reads it at once.
      ...(startup ? { pendingStartup: startup } : {})
    }
  }
  return {
    ...placement,
    initialPtyId: ptyId,
    activate:
      visibility.activate ||
      agentLaunchViewer === 'focus-window' ||
      agentLaunchViewer === 'focus-in-workspace',
    ...(request.surfaceOwner === false && visibility.background
      ? { recordInteraction: false }
      : {}),
    // Why: a paired client resolved explicit mode before PTY materialization; only omitted mode uses host defaults.
    ...(launchAgent ? { launchAgent, ...(viewMode ? { viewMode } : {}) } : {}),
    // Why: CLI-spawned PTYs bake the pane key into env; adopt the same tab id so hook-event attribution keeps working.
    ...(tabId !== undefined ? { id: tabId } : {}),
    ...(leafId ? { initialLeafId: leafId } : {})
  }
}

function moveTabAfter(worktreeId: string, tabId: string, anchorId: string): void {
  const tabs = useAppStore.getState().unifiedTabsByWorktree[worktreeId] ?? []
  const moved = tabs.find((item) => item.entityId === tabId)?.id
  const anchor = tabs.find((item) => item.id === anchorId || item.entityId === anchorId)?.id
  if (moved && anchor) {
    insertUnifiedTabAfterAnchor(worktreeId, moved, anchor)
  }
}

function showTab(
  store: Store,
  { worktreeId, leafId, agentLaunchViewer }: CreateRequest,
  visibility: Visibility,
  tabId: string
): void {
  if (visibility.activate) {
    store.setActiveTabType('terminal', worktreeId)
    store.setActiveTab(tabId)
  } else if (visibility.surfaceOwner) {
    store.revealWorktreeInSidebar(worktreeId, { keepFolds: true })
  }
  if (visibility.surfaceOwner) {
    focusTerminalInitiatedTab(tabId, leafId, worktreeId)
  }
  if (agentLaunchViewer) {
    presentAgentLaunchTab(agentLaunchViewer, worktreeId, tabId, leafId)
  }
}

function recordLaunch(store: Store, request: CreateRequest, { tabId, leafId }: BoundPane): void {
  const { launchConfig, launchToken, launchAgent } = request
  if (launchConfig) {
    registerLaunchRecipe({
      tabId,
      leafId,
      launchConfig,
      ...(launchToken ? { launchToken } : {}),
      ...(launchAgent ? { launchAgent } : {})
    })
    return
  }
  const paneKey = tryMakePaneKey(tabId, leafId)
  if (!request.splitFromLeafId && paneKey) {
    store.clearAgentLaunchConfig(paneKey)
  }
}

/** Runtime splits already use their parent paneKey; reuse the tab rather than minting a colliding ID. */
function bindSplitPane(
  store: Store,
  request: CreateRequest,
  { tabId, leafId, ptyId }: BoundPane,
  sourceLeafId: string,
  activate: boolean
): void {
  const { worktreeId, equalizeSplit: equalize, title } = request
  const direction = request.splitDirection ?? 'horizontal'
  const layout = store.terminalLayoutsByTabId?.[tabId]
  const detail: SplitTerminalPaneDetail = {
    tabId,
    worktreeId,
    paneRuntimeId: -1,
    direction,
    sourceLeafId,
    sourcePtyId: layout?.ptyIdsByLeafId?.[sourceLeafId],
    equalize,
    telemetrySource: request.splitTelemetrySource,
    newLeafId: leafId,
    ptyId,
    ...(activate ? {} : { activate: false })
  }
  const mounted = hasRegisteredRuntimeTerminalTab(tabId, worktreeId)
  if (!mounted) {
    // Hold the cold tab through PTY adoption before topology changes can mount it.
    queueTerminalPaneSplitRequest(detail)
    requestBackgroundTerminalWorktreeMount({ worktreeId, tabIds: [tabId] })
  }
  store.updateTabPtyId(tabId, ptyId)
  store.setTabLayout(
    tabId,
    addSplitLeafToLayout(layout, sourceLeafId, leafId, ptyId, direction, {
      title,
      activateNewLeaf: activate,
      equalize
    })
  )
  if (mounted) {
    dispatchTerminalPaneSplitRequest(detail)
  }
}

/** CLI/runtime PTYs emit hook events before the tab mounts, so the leaf must exist in layout for paneKey validation. */
function bindPane(
  store: Store,
  { tabId, leafId, ptyId }: BoundPane,
  reused: boolean,
  activateLeaf: boolean
): void {
  const layout = reused
    ? activateExistingLeafInLayout(
        store.terminalLayoutsByTabId?.[tabId],
        leafId,
        ptyId,
        undefined,
        { activateLeaf }
      )
    : null
  if (layout) {
    store.updateTabPtyId(tabId, ptyId)
  }
  store.setTabLayout(tabId, layout ?? singlePaneLayoutSnapshot(leafId, ptyId, undefined))
}

function createTerminal(request: CreateRequest) {
  const { worktreeId, ptyId, tabId, leafId, splitFromLeafId, afterTabId, title } = request
  const store = useAppStore.getState()
  const visibility = visibilityOf(request)
  // Why: before activating, so a split into a tab this window lacks does not navigate.
  if (
    ptyId &&
    tabId &&
    leafId &&
    splitFromLeafId &&
    !store.tabsByWorktree[worktreeId]?.some((tab) => tab.id === tabId)
  ) {
    throw new Error(`Terminal tab ${tabId} not found`)
  }
  if (visibility.activate) {
    revealWorkspaceSurface(store, worktreeId)
  }
  if (ptyId && tabId && leafId && wasAgentLaunchPaneClosedByUser(tabId, leafId)) {
    // User close wins while launch waits; stop its agent, tolerating a second kill after host retirement.
    window.api.pty.kill(ptyId).catch(() => {})
    throw new Error('agent_launch_tab_closed')
  }

  const reusedTab = tabToReuse(store, request)
  const startup = startupOf(request)
  const tab =
    reusedTab ??
    store.createTab(
      worktreeId,
      request.targetGroupId,
      request.shellOverride,
      newTabOptions(request, visibility, startup)
    )
  if (reusedTab && afterTabId) {
    moveTabAfter(worktreeId, tab.id, afterTabId)
  }
  // Different reused IDs break the PTY’s baked-in paneKey attribution; warn in dev.
  if (tabId !== undefined && tab.id !== tabId) {
    console.warn(
      `[onCreateTerminal] tabId hint ${tabId} ignored for ptyId ${ptyId}; existing tab ${tab.id} adopted instead (hook attribution will degrade for this terminal)`
    )
  }
  showTab(store, request, visibility, tab.id)
  // Apply runtime titles only to fresh tabs or focus would overwrite reused tabs’ custom titles.
  if (title && !reusedTab) {
    store.setTabCustomTitle(tab.id, title, { recordInteraction: false })
  }
  if (leafId && ptyId) {
    const pane = { tabId: tab.id, leafId, ptyId }
    recordLaunch(store, request, pane)
    if (splitFromLeafId) {
      bindSplitPane(store, request, pane, splitFromLeafId, visibility.activate)
    } else {
      bindPane(store, pane, reusedTab !== undefined, visibility.surfaceOwner)
    }
  }
  if (startup && (reusedTab || ptyId)) {
    store.queueTabStartupCommand(tab.id, startup)
  }
  if (ptyId && visibility.background) {
    requestBackgroundTerminalWorktreeMount({ worktreeId, tabIds: [tab.id] })
  }
  return tab
}

export function registerTerminalPresentationIpcBridge(unsubs: (() => void)[]): void {
  unsubs.push(
    window.api.ui.onLaunchRecipe(registerLaunchRecipe),
    // Why: CLI-driven terminal creation waits for the tabId reply so it can hand the caller a usable handle immediately.
    window.api.ui.onCreateTerminal((request) => {
      const { requestId, worktreeId, ptyId, tabId, leafId, title } = request
      try {
        const tab = createTerminal(request)
        if (requestId) {
          // Why: attest the actual binding; recovery callers compare it with their expected identity.
          const identity =
            ptyId && tabId && leafId
              ? verifyTerminalRevealIdentity(useAppStore.getState(), {
                  worktreeId,
                  tabId: tab.id,
                  leafId,
                  ptyId
                })
              : undefined
          window.api.ui.replyTerminalCreate({
            requestId,
            tabId: tab.id,
            title: title ?? tab.title,
            ...(identity ? { identity } : {})
          })
        }
      } catch (err) {
        if (!requestId) {
          throw err
        }
        window.api.ui.replyTerminalCreate({
          requestId,
          error: err instanceof Error ? err.message : 'Terminal reveal failed'
        })
      }
    })
  )
}
