import type {
  RuntimeTerminalListResultWithoutPreview,
  RuntimeTerminalSummaryWithoutPreview
} from '../../../../../../shared/terminal/runtime/runtime-terminal-contracts'
import { runtimeTargetForOwnerEnvironment } from '@/runtime/rpc/targets/runtime-client-target'
import type { RuntimeClientTarget } from '../../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { parseRemoteRuntimePtyId } from '../../../../../../shared/remote-runtime/remote-runtime-pty-id'
import { toHostSessionTabId } from '../../../../../../shared/workspace-layout/terminal-surface-id'
import {
  AGENT_STATUS_STALE_AFTER_MS,
  isAgentStatusFresh
} from '../../../../../../shared/agent-status/contracts/agent-status-freshness'
import type { AgentStatusEntry } from '../../../../../../shared/agent-status/contracts/agent-status-types'
import type { AppState } from '@/store/types'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { runtimeEnvironmentIdOrLocalUnlessTwin } from '@/lib/workspace/ownership/worktree-runtime-owner'
import type { WorktreeRuntimeOwnerState } from '@/lib/workspace/ownership/worktree-runtime-owner-state'
import { toRuntimeWorktreeSelector } from '@/runtime/rpc/targets/runtime-worktree-selector'
import {
  isTerminalLeafId,
  makePaneKey
} from '../../../../../../shared/workspace-layout/stable-pane-id'
import type { TerminalLayoutSnapshot } from '../../../../../../shared/workspace-layout/terminal-tab-types'
import { detectAgentStatusFromTitle } from '../../../../../../shared/agent-status/title/agent-title-status'

import { getAgentLabel } from '../../../../../../shared/agent-status/title/agent-title-identity'
import { resolveRuntimePaneTitleForLeaf } from '../../../../../../shared/workspace-layout/terminal-topology/runtime-pane-title-leaf-id'

const ACTIVE_AGENT_PROBE_RPC_TIMEOUT_MS = 3000
const ACTIVE_AGENT_TERMINAL_LIST_LIMIT = 200

export type ActiveTerminalNoteTarget = {
  tabId: string
  leafId: string
  ptyId?: string | null
  agent?: string | null
}

export type ActiveTerminalNoteTargetState = {
  activeWorktreeId: AppState['activeWorktreeId']
  activeTabType: AppState['activeTabType']
  activeTabId: AppState['activeTabId']
  activeTabIdByWorktree: AppState['activeTabIdByWorktree']
  tabsByWorktree: Record<
    string,
    readonly { id: string; title?: string; launchAgent?: unknown }[] | undefined
  >
  ptyIdsByTabId?: Record<string, readonly string[] | undefined>
  terminalLayoutsByTabId: Record<
    string,
    | {
        activeLeafId: string | null
        root?: TerminalLayoutSnapshot['root']
        ptyIdsByLeafId?: Record<string, string | undefined>
      }
    | undefined
  >
  runtimePaneTitlesByTabId?: Record<string, Record<number, string> | undefined>
  agentStatusByPaneKey?: ReadonlyMap<string, AgentStatusEntry | undefined>
} & Pick<WorktreeRuntimeOwnerState, 'repos' | 'worktreesByRepo'>

type ActiveAgentRuntimeProbeDescriptor = {
  key: string
  worktreeId: string
  runtimeTarget: RuntimeClientTarget
  noteTarget: ActiveTerminalNoteTarget
}

export function getActiveTerminalNoteTarget(
  state: ActiveTerminalNoteTargetState,
  worktreeId: string
): ActiveTerminalNoteTarget | null {
  if (state.activeWorktreeId !== worktreeId) {
    return null
  }

  const tabId =
    state.activeTabType === 'terminal'
      ? (state.activeTabId ?? state.activeTabIdByWorktree[worktreeId])
      : state.activeTabIdByWorktree[worktreeId]
  if (!tabId || !(state.tabsByWorktree[worktreeId] ?? []).some((tab) => tab.id === tabId)) {
    return null
  }

  const leafId = state.terminalLayoutsByTabId[tabId]?.activeLeafId
  return leafId ? { tabId, leafId } : null
}

export function getActiveAgentNoteTarget(
  state: ActiveTerminalNoteTargetState,
  worktreeId: string,
  now = Date.now()
): ActiveTerminalNoteTarget | null {
  const noteTarget = getActiveTerminalNoteTarget(state, worktreeId)
  if (!noteTarget || !isTerminalLeafId(noteTarget.leafId)) {
    return null
  }

  const activePtyId = getActivePanePtyId(state, noteTarget)
  if (!activePtyId) {
    return null
  }

  const entry = state.agentStatusByPaneKey?.get(makePaneKey(noteTarget.tabId, noteTarget.leafId))
  if (entry && isAgentStatusFresh(entry, now, AGENT_STATUS_STALE_AFTER_MS)) {
    return noteTarget
  }
  // Idle-before-first-hook hints only expose the option; runtime still verifies the focused agent is idle before Enter.
  if (!hasFocusedPaneAgentHint(state, worktreeId, noteTarget)) {
    return null
  }

  return noteTarget
}

export function getActiveAgentRuntimeProbeDescriptor(
  state: ActiveTerminalNoteTargetState,
  worktreeId: string
): ActiveAgentRuntimeProbeDescriptor | null {
  const noteTarget = getActiveTerminalNoteTarget(state, worktreeId)
  if (!noteTarget || !isTerminalLeafId(noteTarget.leafId)) {
    return null
  }
  const activePtyId = getActivePanePtyId(state, noteTarget)
  if (!activePtyId) {
    return null
  }
  // Probe the worktree’s owner host rather than the focused runtime.
  const runtimeTarget = runtimeTargetForOwnerEnvironment(
    runtimeEnvironmentIdOrLocalUnlessTwin(state, worktreeId)
  )
  const runtimeKey =
    runtimeTarget.kind === 'environment' ? `env:${runtimeTarget.environmentId}` : 'local'
  return {
    key: `${runtimeKey}:${worktreeId}:${noteTarget.tabId}:${noteTarget.leafId}:${activePtyId}`,
    worktreeId,
    runtimeTarget,
    noteTarget
  }
}

export async function probeActiveAgentNoteTarget({
  worktreeId,
  runtimeTarget,
  noteTarget
}: ActiveAgentRuntimeProbeDescriptor): Promise<boolean> {
  const terminal = await findActiveRuntimeTerminal(
    runtimeTarget,
    worktreeId,
    noteTarget,
    ACTIVE_AGENT_PROBE_RPC_TIMEOUT_MS
  )
  if (!terminal) {
    return false
  }
  const agentCheck = await callRuntimeRpc<{ isRunningAgent: boolean }>(
    runtimeTarget,
    'terminal.isRunningAgent',
    { terminal: terminal.handle },
    { timeoutMs: ACTIVE_AGENT_PROBE_RPC_TIMEOUT_MS }
  )
  return agentCheck.isRunningAgent
}

export async function findActiveRuntimeTerminal(
  runtimeTarget: RuntimeClientTarget,
  worktreeId: string,
  noteTarget: ActiveTerminalNoteTarget,
  timeoutMs: number,
  options: {
    signal?: AbortSignal
    expectedEnvironmentPairingRevision?: number
    beforeSend?: () => void
  } = {}
): Promise<RuntimeTerminalSummaryWithoutPreview | null> {
  const { terminals } = await callRuntimeRpc<RuntimeTerminalListResultWithoutPreview>(
    runtimeTarget,
    'terminal.list',
    // Why: worktree ids can look like branch names or paths; keep the lookup unambiguous.
    {
      worktree: toRuntimeWorktreeSelector(worktreeId),
      limit: ACTIVE_AGENT_TERMINAL_LIST_LIMIT,
      includeVisualLayouts: false,
      includePreview: false
    },
    { timeoutMs, ...options }
  )
  // Why: paired renderer tabs wrap the host id with `web-terminal-*`.
  const runtimeTabId = toHostSessionTabId(noteTarget.tabId)
  const remote = noteTarget.ptyId ? parseRemoteRuntimePtyId(noteTarget.ptyId) : null
  return (
    terminals.find(
      (terminal) =>
        terminal.tabId === runtimeTabId &&
        terminal.leafId === noteTarget.leafId &&
        (noteTarget.ptyId === undefined ||
          (runtimeTarget.kind === 'environment'
            ? remote?.handle === terminal.handle &&
              (remote.environmentId === null ||
                remote.environmentId === runtimeTarget.environmentId)
            : terminal.ptyId === noteTarget.ptyId))
    ) ?? null
  )
}

function getActivePanePtyId(
  state: ActiveTerminalNoteTargetState,
  noteTarget: ActiveTerminalNoteTarget
): string | null {
  const livePtyIds = state.ptyIdsByTabId?.[noteTarget.tabId] ?? []
  if (livePtyIds.length === 0) {
    return null
  }

  const ptyIdsByLeafId = state.terminalLayoutsByTabId[noteTarget.tabId]?.ptyIdsByLeafId
  if (ptyIdsByLeafId && Object.keys(ptyIdsByLeafId).length > 0) {
    const activeLeafPtyId = ptyIdsByLeafId[noteTarget.leafId]
    // Layout maps can survive reconnect; only live ptyIdsByTabId bindings make Enter safe.
    return activeLeafPtyId && livePtyIds.includes(activeLeafPtyId) ? activeLeafPtyId : null
  }
  return livePtyIds[0] ?? null
}

function hasFocusedPaneAgentHint(
  state: ActiveTerminalNoteTargetState,
  worktreeId: string,
  noteTarget: ActiveTerminalNoteTarget
): boolean {
  const tab = (state.tabsByWorktree[worktreeId] ?? []).find(
    (entry) => entry.id === noteTarget.tabId
  )
  const runtimeTitle = getFocusedRuntimePaneTitle(state, noteTarget)
  if (runtimeTitle !== null) {
    return isRecognizedAgentTitle(runtimeTitle)
  }
  if (tab?.launchAgent) {
    return true
  }

  return tab?.title ? isRecognizedAgentTitle(tab.title) : false
}

function getFocusedRuntimePaneTitle(
  state: ActiveTerminalNoteTargetState,
  noteTarget: ActiveTerminalNoteTarget
): string | null {
  return resolveRuntimePaneTitleForLeaf(
    state.terminalLayoutsByTabId[noteTarget.tabId],
    state.runtimePaneTitlesByTabId?.[noteTarget.tabId],
    noteTarget.leafId
  )
}

function isRecognizedAgentTitle(title: string): boolean {
  return detectAgentStatusFromTitle(title) !== null && getAgentLabel(title) !== null
}
