import {
  LOCAL_EXECUTION_HOST_ID,
  parseExecutionHostId,
  type ExecutionHostId
} from '../../../../shared/execution-host/execution-host'
import { getPtyExecutionHost } from '../../../../shared/terminal/pty/lifecycle/terminal-execution-host'
import type { WorkspaceSessionState } from '../../../../shared/workspace-session/workspace-session-state-types'
import { preserveMissingLeafRecordEntries } from '../../restoring-sessions/terminal-layout-normalization'

import type { TerminalBindingRecoveryOperations } from '../terminal-bindings/terminal-binding-recovery'

type TerminalBindingRecovery = Pick<
  TerminalBindingRecoveryOperations,
  | 'getTerminalLayoutLeafIds'
  | 'getConnectionIdForWorktree'
  | 'isRestorablePtyBinding'
  | 'hasRestorableSshRemotePtyLease'
>

function collectAmbiguousTabIds(
  tabsByWorktree: WorkspaceSessionState['tabsByWorktree']
): ReadonlySet<string> {
  const ownerByTabId = new Map<string, string>()
  const ambiguous = new Set<string>()
  for (const [worktreeId, tabs] of Object.entries(tabsByWorktree)) {
    for (const tab of tabs) {
      if (ownerByTabId.has(tab.id)) {
        ambiguous.add(tab.id)
      } else {
        ownerByTabId.set(tab.id, worktreeId)
      }
    }
  }
  return ambiguous
}

export type WorkspaceSessionTerminalBindingReplayOptions = {
  targetIdForWorktree?: (worktreeId: string) => string | null
  executionHostId?: ExecutionHostId
}

function ptyBindingMatchesExecutionHost(
  ptyId: string,
  executionHostId: ExecutionHostId | undefined
): boolean {
  if (!executionHostId || executionHostId === LOCAL_EXECUTION_HOST_ID) {
    return true
  }
  const owner = getPtyExecutionHost(ptyId)
  // Unscoped legacy IDs still need lease/context checks; known foreign IDs cannot cross hosts.
  return owner === null || owner === executionHostId
}

type TabsByWorktree = WorkspaceSessionState['tabsByWorktree']
type LayoutsByTabId = WorkspaceSessionState['terminalLayoutsByTabId']
type TerminalLayout = LayoutsByTabId[string]

type BindingReplay = {
  priorTabs: TabsByWorktree
  nextTabs: TabsByWorktree
  priorLayouts: LayoutsByTabId
  nextLayouts: LayoutsByTabId
  recovery: TerminalBindingRecovery
  targetIdForWorktree: (worktreeId: string) => string | null
  executionHostId: ExecutionHostId | undefined
  isAmbiguousTab: (tabId: string) => boolean
  worktreeOfTab: (tabId: string) => string | undefined
}

/** Cross-snapshot duplicates can be moves; duplicates within either snapshot make replay ambiguous. */
function createAmbiguousTabCheck(
  priorTabs: TabsByWorktree,
  nextTabs: TabsByWorktree
): (tabId: string) => boolean {
  let ambiguousTabIds: ReadonlySet<string> | undefined
  return (tabId) => {
    ambiguousTabIds ??= new Set([
      ...collectAmbiguousTabIds(priorTabs),
      ...collectAmbiguousTabIds(nextTabs)
    ])
    return ambiguousTabIds.has(tabId)
  }
}

/** Looks up a tab's worktree in the incoming tabs, or in the prior ones for a worktree no longer listed. */
function createWorktreeOfTab(
  priorTabs: TabsByWorktree,
  nextTabs: TabsByWorktree
): (tabId: string) => string | undefined {
  let worktreeIdByTabId: Map<string, string> | undefined
  return (tabId) => {
    if (!worktreeIdByTabId) {
      worktreeIdByTabId = new Map()
      for (const [worktreeId, tabs] of Object.entries({ ...priorTabs, ...nextTabs })) {
        for (const tab of tabs) {
          worktreeIdByTabId.set(tab.id, worktreeId)
        }
      }
    }
    return worktreeIdByTabId.get(tabId)
  }
}

/** Whether a tab's lost pty may come back: its pane is still there and no terminated lease ended it. */
function canRestoreTabPty(
  replay: BindingReplay,
  worktreeId: string,
  tabId: string,
  ptyId: string
): boolean {
  const { recovery } = replay
  const incomingLayout = replay.nextLayouts[tabId]
  const priorLeafId = Object.entries(replay.priorLayouts[tabId]?.ptyIdsByLeafId ?? {}).find(
    ([, leafPtyId]) => leafPtyId === ptyId
  )?.[0]
  const paneWasRemoved =
    incomingLayout !== undefined &&
    priorLeafId !== undefined &&
    !recovery.getTerminalLayoutLeafIds(incomingLayout.root).has(priorLeafId)
  return (
    !paneWasRemoved &&
    ptyBindingMatchesExecutionHost(ptyId, replay.executionHostId) &&
    recovery.isRestorablePtyBinding({
      ptyId,
      worktreeId,
      targetId: replay.targetIdForWorktree(worktreeId),
      tabId
    })
  )
}

/** The incoming tabs with lost ptys put back; the same object when nothing was lost. */
function restoreTabBindings(replay: BindingReplay): TabsByWorktree {
  const { priorTabs, nextTabs } = replay
  if (nextTabs === priorTabs) {
    return nextTabs
  }
  // Copy on write: the session can hold a window's sent objects, which callers still compare.
  let restoredTabs: TabsByWorktree | undefined
  for (const [worktreeId, tabs] of Object.entries(nextTabs)) {
    const priorList = priorTabs[worktreeId]
    if (!priorList || tabs === priorList) {
      continue
    }
    let priorById: Map<string, (typeof priorList)[number]> | undefined
    let restoredList: typeof tabs | undefined
    for (const [index, tab] of tabs.entries()) {
      if (tab.ptyId || replay.isAmbiguousTab(tab.id)) {
        continue
      }
      priorById ??= new Map(priorList.map((candidate) => [candidate.id, candidate]))
      const ptyId = priorById.get(tab.id)?.ptyId
      if (ptyId && canRestoreTabPty(replay, worktreeId, tab.id, ptyId)) {
        restoredList ??= [...tabs]
        restoredList[index] = { ...tab, ptyId }
      }
    }
    if (restoredList) {
      restoredTabs ??= { ...nextTabs }
      restoredTabs[worktreeId] = restoredList
    }
  }
  return restoredTabs ?? nextTabs
}

/** The layout with lost pane ptys, buffers and titles put back, or undefined when none may come back. */
function restoreLayout(
  replay: BindingReplay,
  tabId: string,
  layout: TerminalLayout,
  priorLayout: TerminalLayout | undefined
): TerminalLayout | undefined {
  if (!priorLayout?.ptyIdsByLeafId) {
    return undefined
  }
  const incoming = layout.ptyIdsByLeafId ?? {}
  const missing = Object.entries(priorLayout.ptyIdsByLeafId).filter(
    ([leafId]) => incoming[leafId] === undefined
  )
  if (missing.length === 0 || replay.isAmbiguousTab(tabId)) {
    return undefined
  }
  const { recovery } = replay
  const incomingHasAnyBinding = Object.keys(incoming).length > 0
  const liveLeafIds = recovery.getTerminalLayoutLeafIds(layout.root)
  const worktreeId = replay.worktreeOfTab(tabId)
  const targetId = worktreeId ? replay.targetIdForWorktree(worktreeId) : null
  const restorable = missing.filter(([leafId, ptyId]) => {
    if (
      !liveLeafIds.has(leafId) ||
      !ptyBindingMatchesExecutionHost(ptyId, replay.executionHostId)
    ) {
      return false
    }
    const binding = { ptyId, targetId, worktreeId, tabId, leafId }
    return incomingHasAnyBinding
      ? recovery.hasRestorableSshRemotePtyLease(binding)
      : recovery.isRestorablePtyBinding(binding)
  })
  if (restorable.length === 0) {
    return undefined
  }
  const restored = {
    ...layout,
    ptyIdsByLeafId: { ...Object.fromEntries(restorable), ...incoming }
  }
  for (const field of ['buffersByLeafId', 'scrollbackRefsByLeafId', 'titlesByLeafId'] as const) {
    const entries = preserveMissingLeafRecordEntries(priorLayout[field], layout[field], liveLeafIds)
    if (entries) {
      restored[field] = entries
    }
  }
  return restored
}

/** The incoming layouts with lost bindings put back; the same object when nothing was lost. */
function restoreLayoutBindings(replay: BindingReplay): LayoutsByTabId {
  const { priorLayouts, nextLayouts } = replay
  if (nextLayouts === priorLayouts) {
    return nextLayouts
  }
  let restoredLayouts: LayoutsByTabId | undefined
  for (const [tabId, layout] of Object.entries(nextLayouts)) {
    const priorLayout = priorLayouts[tabId]
    if (layout === priorLayout) {
      continue
    }
    const restored = restoreLayout(replay, tabId, layout, priorLayout)
    if (restored) {
      restoredLayouts ??= { ...nextLayouts }
      restoredLayouts[tabId] = restored
    }
  }
  return restoredLayouts ?? nextLayouts
}

/** Recover stale empty maps unless retirement proves a close; partial maps need live SSH lease proof. */
export function preserveMissingWorkspaceSessionTerminalBindings(
  session: WorkspaceSessionState,
  prior: WorkspaceSessionState | undefined,
  bindingRecovery: TerminalBindingRecovery,
  options: WorkspaceSessionTerminalBindingReplayOptions = {}
): WorkspaceSessionState {
  if (
    !prior ||
    (session.tabsByWorktree === prior.tabsByWorktree &&
      session.terminalLayoutsByTabId === prior.terminalLayoutsByTabId)
  ) {
    return session
  }
  const priorTabs = prior.tabsByWorktree ?? {}
  const nextTabs = session.tabsByWorktree ?? {}
  const replay: BindingReplay = {
    priorTabs,
    nextTabs,
    priorLayouts: prior.terminalLayoutsByTabId ?? {},
    nextLayouts: session.terminalLayoutsByTabId ?? {},
    recovery: bindingRecovery,
    targetIdForWorktree:
      options.targetIdForWorktree ??
      ((worktreeId) => bindingRecovery.getConnectionIdForWorktree(worktreeId)),
    executionHostId: options.executionHostId,
    isAmbiguousTab: createAmbiguousTabCheck(priorTabs, nextTabs),
    worktreeOfTab: createWorktreeOfTab(priorTabs, nextTabs)
  }
  const tabsByWorktree = restoreTabBindings(replay)
  const terminalLayoutsByTabId = restoreLayoutBindings(replay)
  if (tabsByWorktree === nextTabs && terminalLayoutsByTabId === replay.nextLayouts) {
    return session
  }
  return {
    ...session,
    ...(tabsByWorktree !== nextTabs ? { tabsByWorktree } : {}),
    ...(terminalLayoutsByTabId !== replay.nextLayouts ? { terminalLayoutsByTabId } : {})
  }
}

export function sshTargetIdForWorkspaceSessionHost(
  hostId: ExecutionHostId
): ((worktreeId: string) => string | null) | undefined {
  if (hostId === LOCAL_EXECUTION_HOST_ID) {
    return undefined
  }
  const parsed = parseExecutionHostId(hostId)
  return parsed?.kind === 'ssh' ? () => parsed.targetId : () => null
}
