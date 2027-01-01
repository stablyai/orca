/** Execute accepted Codex/Claude account restarts for unmounted local panes so input cannot stay blocked until reveal. */
import { agentCopyForAgent } from '#shared/agent-launch/catalog/agent-copy-id'
import { isTerminalLeafId } from '#shared/workspace-layout/stable-pane-id'
import { warnRunningSessionsUnchecked } from '@/lib/provider-accounts/account-switch-unchecked-toast'
import { useAppStore } from '@/store/index'
import { singlePaneLayoutSnapshot } from '@/store/terminals/layout/terminal-single-pane-layout'
import { hasRegisteredRuntimeTerminalTab } from '@/runtime/hosted-terminals/mounted-surfaces/mounted-terminal-tab-registry'
import {
  buildFreshAccountRestartStartup,
  buildPaneAccountRestartStartup,
  CODEX_WINDOWS_RESTART_UNAVAILABLE,
  notifyWindowsCodexRestartKeptOldAccount,
  showWindowsCodexRestartRefusal
} from '@/lib/agent-session/accounts/agent-account-restart-startup'
import { isForeignMachineCodexPtyId } from '@/lib/agent-session/accounts/codex-pane-selection-lane'
import { getLocalProjectExecutionRuntimeContext } from '@/runtime/hosts/preflight/local-preflight-context'
import {
  getCachedWindowsTerminalCapabilities,
  hasCachedWindowsTerminalCapabilities
} from '@/runtime/hosts/capabilities/windows-terminal-capabilities'
import { ptyDataHandlers } from '../../pty-transport/shutdown/pty-shutdown-data-suspension'
import { collectLeafIds } from '#shared/workspace-layout/terminal-topology/terminal-pane-layout-tree'
import { getWorkspacePath } from '@/lib/workspace/ownership/workspace-path'
import { buildPaneIdentityEnv } from './detached-pane-restart-spawn-context'
import { restartPaneOwner } from '../pane-ownership/codex-restart-main-pane'
import { hasFreeDetachedRestartSlot, holdDetachedRestartSlot } from './detached-pane-restart-slots'
import { restartsDetachedPaneInMain } from './detached-pane-restart-through-main'
import {
  killReplacedCodexPanePty,
  reapUnboundCodexPty,
  releaseReplacedCodexPanePty
} from './detached-pane-restart-pty-release'
import type { TerminalLayoutSnapshot } from '#shared/workspace-layout/terminal-tab-types'
import type { LocatedCodexPane } from './located-codex-pane'
import type { AppState } from '@/store/types'
import type { AccountRestartAgent } from '@/store/terminals/terminal-contracts'
import { ownWorkspaceEntries } from '@/lib/workspace/ownership/own-workspace-entries'
import { confirmQueuedAccountRestart } from '../pane-account-restart-readiness'
import { allowDetachedCodexPaneClaim } from '../codex-bulk-restart-claim'

const inFlightPtyIds = new Set<string>()

export async function sweepUnclaimedCodexPaneRestarts(onSettled?: () => void): Promise<void> {
  const restarts: Promise<void>[] = []
  for (const ptyId of Object.keys(useAppStore.getState().pendingPaneAccountRestarts)) {
    if (!hasFreeDetachedRestartSlot()) {
      break
    }
    restarts.push(restartUnclaimedPane(ptyId, onSettled))
  }
  await Promise.all(restarts)
}

async function restartUnclaimedPane(ptyId: string, onSettled?: () => void): Promise<void> {
  let located: LocatedCodexPane | null = null
  let releaseSlot: (() => void) | null = null
  try {
    // Remote spawns need mounted transport assembly; leave them queued for mount.
    if (isForeignMachineCodexPtyId(ptyId)) {
      return
    }
    // Mounted primary handlers own restart and xterm reconnection, including queue writes racing transport bind.
    if (ptyDataHandlers.has(ptyId) || inFlightPtyIds.has(ptyId)) {
      return
    }
    const state = useAppStore.getState()
    located = locateCodexPane(state, ptyId)
    if (!located) {
      // Wake migrates sleeping unbound IDs; resolve missing ownership only when an extant notice still blocks input.
      if (state.codexRestartNoticeByPtyId[ptyId] && state.consumePendingPaneAccountRestart(ptyId)) {
        state.clearCodexRestartNotice(ptyId)
      }
      return
    }
    // Mounted tabs register before transport bind; taking over in that gap would kill the PTY being attached.
    if (hasRegisteredRuntimeTerminalTab(located.tab.id, located.worktreeId)) {
      return
    }
    inFlightPtyIds.add(ptyId)
    const claimedPane = located
    releaseSlot = holdDetachedRestartSlot(ptyId, () => {
      console.warn('[codex-restart] detached restart spawn stalled; asking again')
      // Why: a late result still adopts and clears this prompt, since main may have stopped the old PTY.
      reopenCurrentCodexRestartPrompt(claimedPane, ptyId)
      onSettled?.()
    })
    if (
      (state.pendingPaneAccountRestarts[ptyId] !== 'codex' &&
        !(await confirmQueuedAccountRestart(ptyId, located.tab))) ||
      ptyDataHandlers.has(ptyId) ||
      hasRegisteredRuntimeTerminalTab(located.tab.id, located.worktreeId)
    ) {
      return
    }
    if (!allowDetachedCodexPaneClaim(useAppStore.getState(), located, ptyId)) {
      return
    }
    const agent = useAppStore.getState().consumePendingPaneAccountRestart(ptyId)
    if (!agent) {
      return
    }
    await executeDetachedCodexPaneRestart(located, ptyId, agent)
  } catch (err) {
    if (err instanceof Error && err.message.includes(CODEX_WINDOWS_RESTART_UNAVAILABLE)) {
      showWindowsCodexRestartRefusal(ptyId)
      return
    }
    console.warn('[codex-restart] detached pane restart failed:', err)
    // Contain each bad claim so later panes still restart and this prompt cannot remain silently answered.
    if (located) {
      reopenCurrentCodexRestartPrompt(located, ptyId)
    } else {
      useAppStore.getState().reopenCodexRestartPrompt(ptyId)
    }
  } finally {
    if (releaseSlot) {
      releaseSlot()
      inFlightPtyIds.delete(ptyId)
      onSettled?.()
    }
  }
}

function locateCodexPane(state: AppState, ptyId: string): LocatedCodexPane | null {
  for (const [worktreeId, tabs] of ownWorkspaceEntries(state.tabsByWorktree)) {
    for (const tab of tabs) {
      if (tab.ptyId !== ptyId && !(state.ptyIdsByTabId[tab.id] ?? []).includes(ptyId)) {
        continue
      }
      const leafId =
        Object.entries(state.terminalLayoutsByTabId[tab.id]?.ptyIdsByLeafId ?? {}).find(
          ([, boundPtyId]) => boundPtyId === ptyId
        )?.[0] ?? null
      // Reject legacy numeric leaves because pane-key environment and main binding require UUIDs.
      return {
        worktreeId,
        tab,
        leafId: leafId !== null && isTerminalLeafId(leafId) ? leafId : null,
        generation: tab.generation ?? 0
      }
    }
  }
  return null
}

async function executeDetachedCodexPaneRestart(
  located: LocatedCodexPane,
  ptyId: string,
  agent: AccountRestartAgent
): Promise<void> {
  const state = useAppStore.getState()
  const { worktreeId, tab, leafId } = located
  if (!isLocatedCodexPaneCurrent(state, located, ptyId)) {
    reopenCurrentCodexRestartPrompt(located, ptyId)
    return
  }
  if (hasRegisteredRuntimeTerminalTab(tab.id, worktreeId) || ptyDataHandlers.has(ptyId)) {
    state.queuePaneAccountRestarts([ptyId], agent)
    return
  }
  if (!leafId) {
    // Why: Claude and agy cannot resume without a leaf's session, and a fresh one would lose the conversation.
    if (agent !== 'codex') {
      return
    }
    // Without a pane identity we cannot replay a copy or tell which split it belongs to.
    const copies = [tab.launchAgentCopy, ...Object.values(tab.launchAgentCopiesByLeafId ?? {})]
    if (copies.some((id) => agentCopyForAgent(id, 'codex'))) {
      reopenCurrentCodexRestartPrompt(located, ptyId)
      return
    }
    // Without a usable layout leaf, stop the old PTY and let the next mount run Codex startup.
    const startup = buildFreshAccountRestartStartup('codex', {
      worktreeId: located.worktreeId,
      shellOverride: located.tab.shellOverride
    })
    const store = useAppStore.getState()
    store.suppressPtyExit(ptyId)
    store.clearTabPtyId(located.tab.id, ptyId)
    store.consumeSuppressedPtyExit(ptyId)
    store.queueTabStartupCommand(located.tab.id, startup)
    store.clearCodexRestartNotice(ptyId)
    killReplacedCodexPanePty(ptyId)
    return
  }
  const startup = buildPaneAccountRestartStartup(agent, {
    worktreeId,
    tabId: tab.id,
    leafId,
    shellOverride: tab.shellOverride
  })
  if (!startup) {
    if (agent === 'codex') {
      reopenCurrentCodexRestartPrompt(located, ptyId)
    } else {
      warnRunningSessionsUnchecked(agent)
    }
    return
  }

  const workspacePath = getWorkspacePath(state, worktreeId)
  const cwd = tab.startupCwd ?? workspacePath ?? undefined
  const capabilities = hasCachedWindowsTerminalCapabilities()
    ? getCachedWindowsTerminalCapabilities()
    : null
  // Carry the mounted spawn’s project runtime context so WSL-defaulted projects stay in the same distro.
  const projectRuntime = getLocalProjectExecutionRuntimeContext(state, worktreeId, undefined, {
    wslAvailable: capabilities?.wslAvailable,
    availableWslDistros: capabilities?.wslDistros ?? null
  })

  const paneOwner = restartPaneOwner(state, worktreeId, tab.id, leafId)
  if (paneOwner === 'missing') {
    // A pane main's layout lacks has no tab to start into; a graft would invent one.
    reopenCurrentCodexRestartPrompt(located, ptyId)
    return
  }
  // A pane main starts restarts in main, as its mounted Restart does; the window spawns none.
  const reopen = () => reopenCurrentCodexRestartPrompt(located, ptyId)
  if (
    paneOwner === 'held' &&
    (await restartsDetachedPaneInMain(state, tab, leafId, ptyId, reopen, agent))
  ) {
    return
  }

  // Transfer hidden ownership without waiting for sizing; main labels replacement exits so parked/pre-attach handlers preserve the pane.
  const spawned = await window.api.pty.spawn({
    cols: 80,
    rows: 24,
    ...(cwd ? { cwd } : {}),
    ...startup,
    env: { ...startup.env, ...buildPaneIdentityEnv(state, worktreeId, tab.id, leafId) },
    worktreeId,
    tabId: tab.id,
    leafId,
    replacesPtyId: ptyId,
    ...(paneOwner === 'window' &&
    restartReplacesLayoutRoot(state.terminalLayoutsByTabId[tab.id], leafId)
      ? { placement: { kind: 'root' as const } }
      : {}),
    ...(tab.shellOverride ? { shellOverride: tab.shellOverride } : {}),
    ...(projectRuntime ? { projectRuntime } : {}),
    initiallyHidden: true
  })

  // Adopt even after old-binding cleanup or mount races because main already stopped the old PTY and the replacement is the only process.
  const store = useAppStore.getState()
  if (!isLocatedCodexPaneLeafAdoptable(store, located, ptyId, spawned.id)) {
    reopenCurrentCodexRestartPrompt(located, ptyId)
    reapUnboundCodexPty(spawned.id, 'stale detached spawn')
    return
  }
  store.updateTabPtyId(tab.id, spawned.id, ptyId)
  if (!useAppStore.getState().ptyIdsByTabId[tab.id]?.includes(spawned.id)) {
    // Reap a replacement whose tab retired during spawn so no unbound PTY leaks in the daemon.
    store.clearCodexRestartNotice(ptyId)
    reapUnboundCodexPty(spawned.id, 'retired-tab spawn')
    return
  }
  if (paneOwner === 'window') {
    rebindCodexPaneLayoutLeaf(tab.id, leafId, spawned.id)
  }
  // Clear both notice IDs because rebinding migrates the old notice onto the replacement PTY.
  store.clearCodexRestartNotice(spawned.id)
  store.clearCodexRestartNotice(ptyId)
  if (agent === 'codex') {
    void notifyWindowsCodexRestartKeptOldAccount(spawned.id)
  }
  releaseReplacedCodexPanePty(ptyId)
}

function isLocatedCodexPaneCurrent(
  state: AppState,
  located: LocatedCodexPane,
  ptyId: string
): boolean {
  const currentTab = state.tabsByWorktree[located.worktreeId]?.find(
    (candidate) => candidate.id === located.tab.id
  )
  if (
    !currentTab ||
    currentTab.worktreeId !== located.worktreeId ||
    (currentTab.generation ?? 0) !== located.generation ||
    !(state.ptyIdsByTabId[located.tab.id] ?? []).includes(ptyId)
  ) {
    return false
  }
  return (
    located.leafId === null ||
    state.terminalLayoutsByTabId[located.tab.id]?.ptyIdsByLeafId?.[located.leafId] === ptyId
  )
}

function isLocatedCodexPaneLeafAdoptable(
  state: AppState,
  located: LocatedCodexPane,
  replacedPtyId: string,
  replacementPtyId: string
): boolean {
  const currentTab = state.tabsByWorktree[located.worktreeId]?.find(
    (candidate) => candidate.id === located.tab.id
  )
  if (!currentTab || (currentTab.generation ?? 0) !== located.generation || !located.leafId) {
    return false
  }
  const boundPtyId = state.terminalLayoutsByTabId[located.tab.id]?.ptyIdsByLeafId?.[located.leafId]
  return boundPtyId === replacedPtyId || boundPtyId === replacementPtyId
}

function reopenCurrentCodexRestartPrompt(located: LocatedCodexPane, replacedPtyId: string): void {
  const state = useAppStore.getState()
  const currentTab = state.tabsByWorktree[located.worktreeId]?.find(
    (candidate) => candidate.id === located.tab.id
  )
  const currentPtyId = located.leafId
    ? state.terminalLayoutsByTabId[located.tab.id]?.ptyIdsByLeafId?.[located.leafId]
    : currentTab?.ptyId
  for (const candidate of [currentPtyId, replacedPtyId]) {
    if (candidate && state.codexRestartNoticeByPtyId[candidate]?.restartRequested) {
      state.reopenCodexRestartPrompt(candidate)
      return
    }
  }
}

// Rewrite only sole-pane roots to name the replacement leaf; split roots must retain siblings and reveal must not mint another leaf.
function restartReplacesLayoutRoot(
  layout: TerminalLayoutSnapshot | undefined,
  leafId: string
): boolean {
  return (
    !collectLeafIds(layout?.root).includes(leafId) &&
    Object.keys(layout?.ptyIdsByLeafId ?? {}).every((id) => id === leafId)
  )
}

function rebindCodexPaneLayoutLeaf(tabId: string, leafId: string, newPtyId: string): void {
  const store = useAppStore.getState()
  const layout = store.terminalLayoutsByTabId[tabId]
  if (restartReplacesLayoutRoot(layout, leafId)) {
    store.setTabLayout(
      tabId,
      singlePaneLayoutSnapshot(leafId, newPtyId, layout?.titlesByLeafId?.[leafId] ?? null)
    )
    return
  }
  store.replaceTerminalLayoutPanePtyId(tabId, leafId, newPtyId)
}
