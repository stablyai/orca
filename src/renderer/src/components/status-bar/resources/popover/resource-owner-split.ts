import type {
  MemorySnapshot,
  WorktreeMemory
} from '../../../../../../shared/diagnostics/process-stats-types'
import type { PtyListedSession } from '../../../../../../shared/terminal/pty/lifecycle/pty-listed-session'
import { isProgramStatusRow } from '../../../../../../shared/program-status/program-status-row'
import { useAppStore } from '../../../../store/index'
import { makePaneKey, parsePaneKey } from '../../../../../../shared/workspace-layout/stable-pane-id'
import { toWebTerminalSurfaceTabId } from '../../../../../../shared/workspace-layout/terminal-surface-id'

export type ResourceOwnerUsage = { memory: number }

/** Orca's tracked memory by who started it, so no single total reads as Orca's own usage. */
export type ResourceOwnerSplit = {
  orca: ResourceOwnerUsage
  browsers?: ResourceOwnerUsage
  agents: ResourceOwnerUsage
  yourProcesses: ResourceOwnerUsage
  /** Teammates' terminals and chats on this machine; absent when none runs here. */
  teammates?: ResourceOwnerUsage
}

type DaemonSessionFacts = Pick<PtyListedSession, 'id' | 'paneKey' | 'agentOwnership'>

/** The snapshot is this machine only, so SSH and paired-server sessions never enter the split. */
export function splitSnapshotByOwner(
  snapshot: MemorySnapshot,
  daemonSessions: readonly DaemonSessionFacts[],
  agentPaneKeys: { has(paneKey: string): boolean }
): ResourceOwnerSplit {
  const daemonById = new Map(daemonSessions.map((session) => [session.id, session]))
  // Chat agents run outside terminals, so they have no session row of their own.
  const agents = { memory: snapshot.agentProcesses?.memory ?? 0 }
  const yourProcesses = { memory: 0 }
  for (const worktree of snapshot.worktrees) {
    for (const session of worktree.sessions) {
      const daemon = daemonById.get(session.sessionId)
      // Why: boot-hydrated samples carry no pane key; the daemon's binding still does.
      const paneKey = session.paneKey ?? daemon?.paneKey ?? null
      // Why: the daemon proves only claimed agents present, so its 'absent' never rules out a hook-reported one.
      const isAgent =
        daemon?.agentOwnership === 'present' || (paneKey !== null && agentPaneKeys.has(paneKey))
      ;(isAgent ? agents : yourProcesses).memory += session.memory
    }
  }
  const browserMemory = snapshot.browserProcesses?.memory ?? 0
  return {
    orca: { memory: snapshot.app.memory },
    ...(browserMemory > 0 ? { browsers: { memory: browserMemory } } : {}),
    agents,
    yourProcesses,
    ...(snapshot.teammates
      ? { teammates: { memory: snapshot.teammates.reduce((sum, t) => sum + t.memory, 0) } }
      : {})
  }
}

/** Agent processes no listed chat row accounts for, such as a server several chats share. */
export function sharedAgentProcessUsage(
  snapshot: MemorySnapshot,
  isListed: (worktree: WorktreeMemory) => boolean
): { cpu: number; memory: number } | null {
  const total = snapshot.agentProcesses
  if (!total || total.memory <= 0) {
    return null
  }
  let cpu = total.cpu
  let memory = total.memory
  for (const worktree of snapshot.worktrees) {
    if (!worktree.chats || !isListed(worktree)) {
      continue
    }
    for (const chat of worktree.chats) {
      cpu -= chat.cpu
      memory -= chat.memory
    }
  }
  return memory > 0 ? { cpu: Math.max(0, cpu), memory } : null
}

/** Panes with a real agent; a finished program's kept result row is not one. A server's own pane
 *  keys are looked up under the key this window mirrors its agent status to. */
export function readAgentPaneKeys(serverKeys = false): { has(paneKey: string): boolean } {
  const statuses = useAppStore.getState().agentStatusByPaneKey
  const isAgent = (paneKey: string): boolean => {
    const entry = statuses.get(paneKey)
    return entry !== undefined && !isProgramStatusRow(entry)
  }
  return {
    has: (paneKey) => {
      const parsed = serverKeys ? parsePaneKey(paneKey) : null
      return parsed
        ? isAgent(makePaneKey(toWebTerminalSurfaceTabId(parsed.tabId), parsed.leafId))
        : isAgent(paneKey)
    }
  }
}
