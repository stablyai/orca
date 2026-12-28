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
  const priorLayouts = prior.terminalLayoutsByTabId ?? {}
  const nextLayouts = session.terminalLayoutsByTabId ?? {}
  // Cross-snapshot duplicates can be moves; duplicates within either snapshot make replay ambiguous.
  let ambiguousTabIds: ReadonlySet<string> | null = null
  const getAmbiguousTabIds = (): ReadonlySet<string> => {
    ambiguousTabIds ??= new Set<string>([
      ...collectAmbiguousTabIds(priorTabs),
      ...collectAmbiguousTabIds(nextTabs)
    ])
    return ambiguousTabIds
  }
  const targetIdForWorktree =
    options.targetIdForWorktree ??
    ((worktreeId: string) => bindingRecovery.getConnectionIdForWorktree(worktreeId))

  // Copy on write: the session can hold a window's sent objects, which callers still compare.
  let restoredTabs: typeof nextTabs | undefined
  let restoredLayouts: typeof nextLayouts | undefined

  if (nextTabs !== priorTabs) {
    for (const [worktreeId, tabs] of Object.entries(nextTabs)) {
      const priorList = priorTabs[worktreeId]
      if (!priorList || tabs === priorList) {
        continue
      }
      let priorById: Map<string, (typeof priorList)[number]> | undefined
      for (const [index, tab] of tabs.entries()) {
        if (tab.ptyId) {
          continue
        }
        if (getAmbiguousTabIds().has(tab.id)) {
          continue
        }
        priorById ??= new Map(priorList.map((candidate) => [candidate.id, candidate]))
        const priorTab = priorById.get(tab.id)
        const incomingLayout = nextLayouts[tab.id]
        const priorLayout = priorLayouts[tab.id]
        const priorPtyLeafId = priorLayout
          ? Object.entries(priorLayout.ptyIdsByLeafId ?? {}).find(
              ([, ptyId]) => ptyId === priorTab?.ptyId
            )?.[0]
          : undefined
        const bindingLeafWasRemoved =
          incomingLayout !== undefined &&
          priorPtyLeafId !== undefined &&
          !bindingRecovery.getTerminalLayoutLeafIds(incomingLayout.root).has(priorPtyLeafId)
        if (
          priorTab?.ptyId &&
          !bindingLeafWasRemoved &&
          ptyBindingMatchesExecutionHost(priorTab.ptyId, options.executionHostId) &&
          bindingRecovery.isRestorablePtyBinding({
            ptyId: priorTab.ptyId,
            worktreeId,
            targetId: targetIdForWorktree(worktreeId),
            tabId: tab.id
          })
        ) {
          restoredTabs ??= { ...nextTabs }
          const restored = restoredTabs[worktreeId] === tabs ? [...tabs] : restoredTabs[worktreeId]!
          restored[index] = { ...tab, ptyId: priorTab.ptyId }
          restoredTabs[worktreeId] = restored
        }
      }
    }
  }

  let worktreeIdByTabId: Map<string, string> | null = null
  const getWorktreeIdByTabId = (): Map<string, string> => {
    if (!worktreeIdByTabId) {
      worktreeIdByTabId = new Map<string, string>()
      for (const [worktreeId, priorList] of Object.entries(priorTabs)) {
        const tabs =
          nextTabs !== priorTabs && Object.hasOwn(nextTabs, worktreeId)
            ? nextTabs[worktreeId]
            : priorList
        if (!tabs) {
          continue
        }
        for (const tab of tabs) {
          worktreeIdByTabId.set(tab.id, worktreeId)
        }
      }
      if (nextTabs !== priorTabs) {
        for (const [worktreeId, tabs] of Object.entries(nextTabs)) {
          if (Object.hasOwn(priorTabs, worktreeId)) {
            continue
          }
          for (const tab of tabs) {
            worktreeIdByTabId.set(tab.id, worktreeId)
          }
        }
      }
    }
    return worktreeIdByTabId
  }

  if (nextLayouts !== priorLayouts) {
    for (const [tabId, layout] of Object.entries(nextLayouts)) {
      const priorLayout = priorLayouts[tabId]
      if (layout === priorLayout || !priorLayout?.ptyIdsByLeafId) {
        continue
      }
      const incoming = layout.ptyIdsByLeafId ?? {}
      const missingPriorEntries = Object.entries(priorLayout.ptyIdsByLeafId).filter(
        ([leafId]) => incoming[leafId] === undefined
      )
      if (missingPriorEntries.length === 0 || getAmbiguousTabIds().has(tabId)) {
        continue
      }
      const incomingHasAnyBinding = Object.keys(incoming).length > 0
      const liveLeafIds = bindingRecovery.getTerminalLayoutLeafIds(layout.root)
      const worktreeId = getWorktreeIdByTabId().get(tabId)
      const targetId = worktreeId ? targetIdForWorktree(worktreeId) : null
      const restorableBindings = Object.fromEntries(
        missingPriorEntries.filter(
          ([leafId, ptyId]) =>
            liveLeafIds.has(leafId) &&
            ptyBindingMatchesExecutionHost(ptyId, options.executionHostId) &&
            (incomingHasAnyBinding
              ? bindingRecovery.hasRestorableSshRemotePtyLease({
                  ptyId,
                  targetId,
                  worktreeId,
                  tabId,
                  leafId
                })
              : bindingRecovery.isRestorablePtyBinding({
                  ptyId,
                  targetId,
                  worktreeId,
                  tabId,
                  leafId
                }))
        )
      )
      if (Object.keys(restorableBindings).length === 0) {
        continue
      }

      const restoredLayout = { ...layout, ptyIdsByLeafId: { ...restorableBindings, ...incoming } }
      restoredLayouts ??= { ...nextLayouts }
      restoredLayouts[tabId] = restoredLayout
      const buffersByLeafId = preserveMissingLeafRecordEntries(
        priorLayout.buffersByLeafId,
        layout.buffersByLeafId,
        liveLeafIds
      )
      const scrollbackRefsByLeafId = preserveMissingLeafRecordEntries(
        priorLayout.scrollbackRefsByLeafId,
        layout.scrollbackRefsByLeafId,
        liveLeafIds
      )
      const titlesByLeafId = preserveMissingLeafRecordEntries(
        priorLayout.titlesByLeafId,
        layout.titlesByLeafId,
        liveLeafIds
      )
      if (buffersByLeafId) {
        restoredLayout.buffersByLeafId = buffersByLeafId
      }
      if (scrollbackRefsByLeafId) {
        restoredLayout.scrollbackRefsByLeafId = scrollbackRefsByLeafId
      }
      if (titlesByLeafId) {
        restoredLayout.titlesByLeafId = titlesByLeafId
      }
    }
  }

  if (!restoredTabs && !restoredLayouts) {
    return session
  }
  return {
    ...session,
    ...(restoredTabs ? { tabsByWorktree: restoredTabs } : {}),
    ...(restoredLayouts ? { terminalLayoutsByTabId: restoredLayouts } : {})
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
