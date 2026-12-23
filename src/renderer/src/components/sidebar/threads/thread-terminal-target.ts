import { useAppStore } from '@/store'
import { findRegisteredTerminalTab } from '@/runtime/hosted-terminals/mounted-surfaces/mounted-terminal-tab-registry'
import { getTerminalIncarnationHandle } from '@/components/terminal/tab-lifecycle/terminal-close-incarnation'
import { closeTerminalTab } from '@/components/terminal/tab-lifecycle/terminal-tab-actions'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { toRuntimeWorktreeSelector } from '@/runtime/rpc/targets/runtime-worktree-selector'
import {
  captureTerminalSurfaceIdentity,
  isRetainedTerminalSurfaceIdentity
} from '../../../../../shared/workspace-layout/terminal-surfaces/terminal-tab-close'
import { makePaneKey, parsePaneKey } from '../../../../../shared/workspace-layout/stable-pane-id'
import { toHostSessionPaneKey } from '../../../../../shared/workspace-layout/terminal-surface-id'
import type {
  RuntimeTerminalListResultWithoutPreview,
  RuntimeTerminalResolvePane
} from '../../../../../shared/terminal/runtime/runtime-terminal-contracts'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import type { SavedThread, SidebarThread } from './thread-record'
import type { PendingClose } from './pending-close'

type TerminalStop = Extract<PendingClose, { kind: 'terminal' }>

function tabLeaves(workspace: string, tabId: string) {
  const state = useAppStore.getState()
  const layout = state.terminalLayoutsByTabId[tabId]
  const manager = findRegisteredTerminalTab(tabId, workspace)?.tab.getManager()
  const leaves = new Set<string>(manager?.getPanes().map((pane) => pane.leafId))
  if (layout?.root?.type === 'leaf') {
    leaves.add(layout.root.leafId)
  }
  for (const leaf of Object.keys(layout?.ptyIdsByLeafId ?? {})) {
    leaves.add(leaf)
  }
  return { leaves, split: layout?.root?.type === 'split' || leaves.size > 1 }
}

function binding(workspace: string, tabId: string, leafId: string) {
  const mounted = findRegisteredTerminalTab(tabId, workspace)?.tab
  const manager = mounted?.getManager()
  const surface = captureTerminalSurfaceIdentity(useAppStore.getState(), workspace, tabId, leafId)
  if (!surface || !manager || !mounted || !leafId) {
    return surface
  }
  const id = manager.getNumericIdForLeaf(leafId)
  return id == null
    ? null
    : { ...surface, hasLeaf: true, ptyId: mounted.getPtyIdForPane(id) ?? surface.ptyId }
}

export function captureThreadPane(thread: SidebarThread, record: SavedThread) {
  const { workspace, pane } = record
  const { id: tabId, agentLaunchPane } = thread.tab
  const launch = pane === `launch-${tabId}`
  const parsed = parsePaneKey(pane)
  const { leaves, split } = tabLeaves(workspace, tabId)
  const leafId = launch
    ? (agentLaunchPane?.leafId ?? (!split ? [...leaves][0] : undefined))
    : parsed?.leafId
  if ((!launch && parsed?.tabId !== tabId) || (!leafId && (!launch || split))) {
    throw new Error('No unique thread pane')
  }
  const read = () => {
    const surface = binding(workspace, tabId, leafId ?? '')
    if (!launch || !surface || surface.ptyId || tabLeaves(workspace, tabId).split) {
      return surface
    }
    const state = useAppStore.getState()
    const tab = state.tabsByWorktree[workspace]?.find((item) => item.id === tabId)
    const ptys = state.ptyIdsByTabId[tabId]
    return { ...surface, ptyId: tab?.ptyId ?? (ptys?.length === 1 ? ptys[0] : null) }
  }
  const original = read()
  if (!original) {
    throw new Error('Thread pane unavailable')
  }
  const check = () => {
    const current = read()
    if (
      !current ||
      !isRetainedTerminalSurfaceIdentity(original, current) ||
      original.ptyId !== current.ptyId ||
      original.incarnationId !== current.incarnationId ||
      original.hasLeaf !== current.hasLeaf
    ) {
      throw new Error('Thread pane changed')
    }
  }
  const stillOpen = () => {
    const current = read()
    return !!current && (!leafId || current.hasLeaf || !!current.ptyId)
  }
  const cancelLaunch = () => {
    check()
    const state = useAppStore.getState()
    const tab = state.tabsByWorktree[workspace]?.find((item) => item.id === tabId)
    if (
      !launch ||
      !tab?.launchAgent ||
      tab.restoredFromSession ||
      tab.ptyId ||
      state.ptyIdsByTabId[tabId]?.length ||
      tabLeaves(workspace, tabId).split ||
      tab.agentLaunchPane?.operationId !== agentLaunchPane?.operationId
    ) {
      return false
    }
    closeTerminalTab(tabId, { reason: 'user', skipRunningProcessConfirm: true, rejectPinned: true })
    return true
  }
  return {
    check,
    stillOpen,
    cancelLaunch,
    launch,
    original,
    pane: leafId ? makePaneKey(tabId, leafId) : null
  }
}

export async function resolveThreadTerminal(
  surface: ReturnType<typeof captureThreadPane>,
  record: SavedThread,
  target: RuntimeClientTarget,
  revision: number | undefined
): Promise<TerminalStop> {
  const { pane, original } = surface
  if (!pane) {
    throw new Error('Missing terminal pane')
  }
  const paneKey = toHostSessionPaneKey(pane)
  const { terminal } = await callRuntimeRpc<{ terminal: RuntimeTerminalResolvePane }>(
    target,
    'terminal.resolvePane',
    { paneKey, worktreeId: record.workspace },
    { expectedEnvironmentPairingRevision: revision, timeoutMs: 5000 }
  )
  surface.check()
  const bound = original.ptyId
  if (
    !terminal?.handle ||
    !terminal.ptyId ||
    makePaneKey(terminal.tabId, terminal.leafId) !== paneKey ||
    (original.incarnationId && original.incarnationId !== terminal.incarnationId) ||
    (target.kind === 'environment'
      ? bound && getTerminalIncarnationHandle(bound, target.environmentId) !== terminal.handle
      : terminal.executionHostId !== record.host || (bound && bound !== terminal.ptyId))
  ) {
    throw new Error('Terminal identity unavailable')
  }
  return {
    kind: 'terminal',
    pane,
    revision,
    handle: terminal.handle,
    ptyId: terminal.ptyId,
    incarnationId: terminal.incarnationId
  }
}

// A closed pane may leave its agent running. Only a fresh, complete inventory can prove absence.
export async function verifyThreadTerminal(
  target: RuntimeClientTarget,
  record: SavedThread,
  stop: TerminalStop,
  revision: number | undefined
) {
  const list = (limit: number, handles?: string[]) =>
    callRuntimeRpc<RuntimeTerminalListResultWithoutPreview>(
      target,
      'terminal.list',
      {
        worktree: toRuntimeWorktreeSelector(record.workspace),
        limit,
        handles,
        includePreview: false,
        includeVisualLayouts: false,
        requireFreshPtyLiveness: true
      },
      { expectedEnvironmentPairingRevision: revision, timeoutMs: 10000 }
    )
  let inventory = await list(1, [stop.handle])
  // The PTY can outlive its handle. Check the complete workspace before inferring exit.
  if (!inventory.terminals.some((item) => item.handle === stop.handle)) {
    inventory = await list(200)
    if (inventory.truncated && inventory.totalCount > inventory.terminals.length) {
      inventory = await list(inventory.totalCount)
    }
  }
  const owner = target.kind === 'environment' ? 'local' : record.host
  const current = inventory.terminals.find(
    (item) => item.handle === stop.handle || item.ptyId === stop.ptyId
  )
  if (!current) {
    return inventory.truncated === false && inventory.hostScope?.hostIds.includes(owner)
      ? 'exited'
      : 'unknown'
  }
  if (
    current.handle !== stop.handle ||
    current.ptyId !== stop.ptyId ||
    (stop.incarnationId && current.incarnationId !== stop.incarnationId) ||
    current.executionHostId !== owner ||
    current.verdict === 'unverifiable'
  ) {
    return 'unknown'
  }
  return current.verdict === 'exited' ? 'exited' : 'live'
}
