import { projectedStructuredChatTabName } from '@/runtime/native-chat/naming/structured-chat-tab-name'
import type { StructuredChatTabNames } from '@/runtime/native-chat/naming/structured-chat-tab-name'
import { structuredChatTabById } from '../tab-identity/structured-chat-tab-index'
import {
  isTerminalLeafId,
  makePaneKey
} from '../../../../../shared/workspace-layout/stable-pane-id'
import { resolveTerminalTitleAgentType } from '../../../../../shared/agent-status/title/terminal-title-agent-type'
import { detectAgentSendTitleStatus } from './agent-send-title-status'
import { resolveRuntimePaneTitleLeafResolution } from '../../../../../shared/workspace-layout/terminal-topology/runtime-pane-title-leaf-id'
import type { RuntimePaneTitleLeafResolution } from '../../../../../shared/workspace-layout/terminal-topology/runtime-pane-title-leaf-id'
import {
  deriveRunningAgentSendTargets,
  deriveStatuslessStructuredAgentSendTargets,
  hookSilentAgentSendRefusal,
  launchAgentMayOwnPane,
  runningAgentMessageTarget,
  runningAgentSendTargetAgentType
} from './running-agent-targets'
import type { RunningAgentSendTarget, RunningAgentTargetState } from './running-agent-targets'
import type { AgentType } from '../../../../../shared/agent-status/contracts/agent-status-types'
import type { AppState } from '@/store/types'
import type { TerminalTab } from '../../../../../shared/workspace-layout/terminal-tab-types'
import { managedAgentPolicy } from '../../../../../shared/orca-profiles/managed-device-policy'
import { deviceAllowsAgent } from '../../../../../shared/orca-profiles/managed-agent-launch'
import type { AgentMessageTarget } from './agent-message-target'

export type NotesSendAgentTargetState = RunningAgentTargetState &
  Pick<AppState, 'runtimePaneTitlesByTabId'>

export type NotesSendAgentTarget = {
  paneKey: string
  tabId: string
  messageTarget: AgentMessageTarget
  agentType: AgentType | null | undefined
  tabTitle: string
  status: 'eligible' | 'disabled'
  disabledReason?: string
}

type AgentTitleEvidence = {
  status: NonNullable<ReturnType<typeof detectAgentSendTitleStatus>>
  title: string
}

function detectTitleHintPaneEvidence(
  paneTitleResolution: RuntimePaneTitleLeafResolution,
  tabTitle: string
): AgentTitleEvidence | null {
  if (paneTitleResolution.title !== null) {
    const status = detectAgentSendTitleStatus(paneTitleResolution.title)
    return status ? { status, title: paneTitleResolution.title } : null
  }
  // Use enriched tab title only before the leaf gets its own runtime title, as isTerminalRunningAgent does.
  if (paneTitleResolution.hasAnyPaneTitle) {
    return null
  }
  const status = detectAgentSendTitleStatus(tabTitle)
  return status ? { status, title: tabTitle } : null
}

/** Add live title-backed terminals and chats the host has not published yet. launchAgent gives stronger ownership than manual title hints; hints expose targets only, while runtime independently verifies guarded writes. */
export function deriveNotesSendAgentTargets(
  state: NotesSendAgentTargetState,
  worktreeId: string,
  chatNames: StructuredChatTabNames
): NotesSendAgentTarget[] {
  const targets: NotesSendAgentTarget[] = [
    ...deriveRunningAgentSendTargets(state, worktreeId),
    ...deriveStatuslessStructuredAgentSendTargets(state, worktreeId)
  ].map((target) => {
    const tab = structuredChatTabById(state.unifiedTabsByWorktree, worktreeId, target.tabId)
    const title =
      target.kind === 'structured-session' && tab?.entityId === target.sessionId
        ? projectedStructuredChatTabName(tab, chatNames)
        : undefined
    return toNotesSendAgentTarget(target, title)
  })

  for (const tab of state.tabsByWorktree[worktreeId] ?? []) {
    const titleHintTarget = deriveTitleHintAgentTarget(state, tab)
    if (!titleHintTarget) {
      continue
    }

    // Launch ownership permits fresh titles to override stale same-pane status; manual hints may only add missing rows.
    if (tab.launchAgent) {
      mergeLaunchAgentTitleTarget(targets, titleHintTarget)
    } else {
      mergeManualAgentTitleTarget(targets, titleHintTarget)
    }
  }

  return managedAgentPolicy
    ? targets.filter(({ agentType }) => agentType && deviceAllowsAgent(agentType))
    : targets
}

function toNotesSendAgentTarget(
  target: RunningAgentSendTarget,
  title?: string
): NotesSendAgentTarget {
  return {
    paneKey: target.paneKey,
    tabId: target.tabId,
    messageTarget: runningAgentMessageTarget(target),
    agentType: runningAgentSendTargetAgentType(target),
    tabTitle: target.kind === 'terminal' ? target.tab.title : (title ?? target.title),
    status: target.status,
    ...(target.disabledReason ? { disabledReason: target.disabledReason } : {})
  }
}

function deriveTitleHintAgentTarget(
  state: NotesSendAgentTargetState,
  tab: TerminalTab
): NotesSendAgentTarget | null {
  const layout = state.terminalLayoutsByTabId[tab.id]
  const leafId = layout?.activeLeafId
  if (!leafId || !isTerminalLeafId(leafId)) {
    return null
  }

  const ptyId = layout.ptyIdsByLeafId?.[leafId] ?? null
  if (!ptyId || !state.ptyIdsByTabId[tab.id]?.includes(ptyId)) {
    return null
  }

  const paneTitles = state.runtimePaneTitlesByTabId[tab.id]
  const paneTitleResolution = resolveRuntimePaneTitleLeafResolution(layout, paneTitles, leafId)
  const titleEvidence = detectTitleHintPaneEvidence(paneTitleResolution, tab.title)
  if (!titleEvidence) {
    // Launch metadata can precede actual TUI startup; require current matching title evidence for discovery.
    return null
  }
  const agentType =
    (launchAgentMayOwnPane(tab, ptyId) ? tab.launchAgent : null) ??
    resolveTerminalTitleAgentType(titleEvidence.title)
  // Without the agent's own turn-end report, a title cannot rule out an approval menu its hooks hide.
  const disabledReason =
    titleEvidence.status === 'permission'
      ? 'Agent needs permission'
      : hookSilentAgentSendRefusal(state, tab, ptyId, null, titleEvidence.title)

  return {
    paneKey: makePaneKey(tab.id, leafId),
    tabId: tab.id,
    messageTarget: {
      kind: 'terminal',
      tabId: tab.id,
      leafId,
      ...(managedAgentPolicy ? { ptyId, agent: agentType } : {})
    },
    agentType,
    tabTitle: tab.title,
    status: disabledReason ? 'disabled' : 'eligible',
    ...(disabledReason ? { disabledReason } : {})
  }
}

// Agent-state refusals come from the agent's own reports; a title cannot clear them.
function refusesForAgentState(target: NotesSendAgentTarget): boolean {
  return (
    target.disabledReason === 'Agent needs permission' ||
    target.disabledReason === 'Agent may be waiting for approval' ||
    target.disabledReason === 'Update Orca on this host to send to this agent'
  )
}

// Manual hints are weakest; never duplicate status/launch rows, including disabled ones.
function mergeManualAgentTitleTarget(
  targets: NotesSendAgentTarget[],
  target: NotesSendAgentTarget
): void {
  if (targets.some((existing) => existing.tabId === target.tabId)) {
    return
  }
  targets.push(target)
}

function mergeLaunchAgentTitleTarget(
  targets: NotesSendAgentTarget[],
  target: NotesSendAgentTarget
): void {
  const samePaneIndex = targets.findIndex((existing) => existing.paneKey === target.paneKey)
  if (samePaneIndex !== -1) {
    const existing = targets[samePaneIndex]
    if (existing.status === 'eligible' || refusesForAgentState(existing)) {
      return
    }

    // Sleep/resume can leave stale hook status; prefer fresh live-title evidence on the same launch-owned pane.
    if (existing.agentType && existing.agentType !== 'unknown') {
      target.agentType = existing.agentType
      if (managedAgentPolicy && target.messageTarget.kind === 'terminal') {
        target.messageTarget.agent = existing.agentType
      }
    }
    target.tabTitle = existing.tabTitle || target.tabTitle
    targets[samePaneIndex] = target
    return
  }

  // Deduplicate fresh/permission rows by tab or an active split shell could create a bogus second target.
  if (
    targets.some(
      (existing) =>
        existing.tabId === target.tabId &&
        (existing.status === 'eligible' || refusesForAgentState(existing))
    )
  ) {
    return
  }

  targets.push(target)
}
