import { detectAgentStatusFromTitle as detectAgentStatusFromTitleDefault } from '#shared/agent-status/title/agent-title-status'
import { useAppStore } from '@/store/index'
import {
  readLiveRuntimePaneTitle,
  readLiveTerminalTabTitle
} from '@/store/keyed-subscriptions/live-tab-title-store'
import { isFreshNonDoneAgentStatus } from '#shared/agent-status/contracts/agent-status-freshness'
import type { AgentStatusEntry, AgentType } from '#shared/agent-status/contracts/agent-status-types'
import { registerAgentHookTerminalLifecycleHandler } from '../../agent-completion/agent-hook-terminal-lifecycle'
import type { AgentCompletionStatusSnapshot } from '../../agent-completion/agent-completion-coordinator-types'
import { resolveCompatibleAgentTypeForOwner } from '#shared/agent-status/title/agent-title-owner'
import { resolveExplicitTerminalTitleAgentType } from '#shared/agent-status/title/terminal-title-agent-type'
import { recognizeAgentLaunchCommand } from '#shared/agent-launch/startup/agent-command-line-intent'
import type { TerminalAgent } from '#shared/agent-status/identity/terminal-agent'
import { isTuiAgent } from '#shared/agent-launch/catalog/tui-agent-config'

import { TypedShellCommand } from './typed-shell-command'

import type { ConnectPanePtySession } from '../connect-pane-pty-session'
import type { CommandInferredPaneAgent } from './command-inferred-pane-agent-members'
import type { PaneSessionBase, PaneAgentTurn } from '../pane-session-field-groups'

export type CommandInferredPaneAgentSession = PaneSessionBase &
  CommandInferredPaneAgent &
  PaneAgentTurn &
  Pick<
    ConnectPanePtySession,
    | 'startAcceptedInferredCommand'
    | 'requestKnownWindowsShiftEnterReconfirmation'
    | 'suppressNativeWindowsIdleCodexFocusReports'
  >

export function installCommandInferredPaneAgent(session: CommandInferredPaneAgentSession): void {
  const detectAgentStatusFromTitle =
    session.deps.detectAgentStatusFromTitle ?? detectAgentStatusFromTitleDefault
  // Shadow typed shell commands to infer manual agent launches without launch metadata.
  session.commandInferredPaneAgent = null
  session.typedCommand = new TypedShellCommand()
  session.commandInferredPaneAgentGeneration = 0
  session.startAcceptedInferredCommand = (_agent: TerminalAgent): void => {}
  session.requestKnownWindowsShiftEnterReconfirmation = (): void => {}
  session.rememberCommandInferredPaneAgent = (): void => {
    const commandLine = session.typedCommand.take()
    const candidateAgent = commandLine
      ? (recognizeAgentLaunchCommand(commandLine)?.agent ?? null)
      : null
    const state = useAppStore.getState()
    const registeredLaunchAgent =
      state.agentLaunchConfigByPaneKey[session.cacheKey]?.identity.agentType
    // TUI input may spell an agent command; confirmed process or pane launch ownership outranks typed inference.
    const hasStrongerAgentOwnership =
      Boolean(state.paneForegroundAgentByPaneKey[session.cacheKey]?.agent) ||
      isTuiAgent(registeredLaunchAgent)
    const nextAgent = hasStrongerAgentOwnership ? null : candidateAgent
    session.commandInferredPaneAgent = nextAgent
    session.commandInferredPaneAgentGeneration += 1
    if (nextAgent) {
      session.startAcceptedInferredCommand(nextAgent)
    }
  }
  session.clearCommandInferredPaneAgent = (): void => {
    session.commandInferredPaneAgent = null
    session.typedCommand.clear()
    session.commandInferredPaneAgentGeneration += 1
  }
  session.clearCommandInferredPaneAgentAfterPtySideEffects = (): void => {
    const generation = session.commandInferredPaneAgentGeneration
    session.typedCommand.clear()
    queueMicrotask(() => {
      setTimeout(() => {
        if (session.commandInferredPaneAgentGeneration === generation) {
          session.clearCommandInferredPaneAgent()
        }
      }, 0)
    })
  }
  session.cancelSuspendedShellCommandInference = (): void => session.typedCommand.cancelSuspension()
  session.getLivePaneAgentTitle = (): string | null => {
    const state = useAppStore.getState()
    const runtimeTitle = readLiveRuntimePaneTitle(
      state.runtimePaneTitlesByTabId,
      session.deps.tabId,
      session.pane.id
    )
    const tab = (state.tabsByWorktree[session.deps.worktreeId] ?? []).find(
      (entry) => entry.id === session.deps.tabId
    )
    const tabTitle = tab ? readLiveTerminalTabTitle(tab.id, tab.title) : undefined
    return runtimeTitle ?? tabTitle ?? null
  }
  // Only fresh, unfinished pane rows prove current ownership; stale/completed rows can belong to a previous agent.
  session.isFreshActivePaneAgentEntry = (
    entry: AgentStatusEntry | undefined
  ): entry is AgentStatusEntry => {
    return isFreshNonDoneAgentStatus(entry)
  }
  session.shouldSuppressTitleCompletionForFreshHook = (
    title: string,
    activeHookStatus: AgentStatusEntry | undefined
  ): boolean => {
    if (
      detectAgentStatusFromTitle(title) === 'working' ||
      !isFreshNonDoneAgentStatus(activeHookStatus)
    ) {
      return false
    }
    const explicitTitleAgentType = resolveExplicitTerminalTitleAgentType(title)
    const activeHookAgentForTitle = resolveCompatibleAgentTypeForOwner(
      activeHookStatus?.agentType,
      explicitTitleAgentType
    )
    const titleNamesDifferentKnownAgent =
      explicitTitleAgentType &&
      activeHookStatus?.agentType &&
      activeHookStatus.agentType !== 'unknown' &&
      activeHookAgentForTitle !== explicitTitleAgentType
    return !titleNamesDifferentKnownAgent
  }
  session.pendingSuppressedTitleSideEffects = null
  session.clearSuppressedTitleSideEffects = (): void => {
    session.pendingSuppressedTitleSideEffects = null
  }
  session.applyAgentCompletionSideEffects = (
    title: string,
    agentType: AgentType | undefined
  ): void => {
    session.setFocusReportSuppressionForAgentCompletion(title, agentType)
    session.queueAgentIdleTerminalModeReset()
  }
  session.preserveSuppressedTitleSideEffects = (
    title: string,
    activeHookStatus: AgentStatusEntry
  ): void => {
    session.pendingSuppressedTitleSideEffects = {
      title,
      agentType: activeHookStatus.agentType
    }
    if (activeHookStatus.state === 'waiting' || activeHookStatus.state === 'blocked') {
      session.suppressNativeWindowsIdleCodexFocusReports = false
      session.queueAgentIdleTerminalModeReset()
    }
  }
  session.handleAgentHookTerminalLifecycle = (payload: AgentCompletionStatusSnapshot): void => {
    const pending = session.pendingSuppressedTitleSideEffects
    if (!pending) {
      return
    }
    const payloadAgentForPending = resolveCompatibleAgentTypeForOwner(
      payload.agentType,
      pending.agentType
    )
    const belongsToPendingAgent =
      !pending.agentType ||
      pending.agentType === 'unknown' ||
      !payload.agentType ||
      payload.agentType === 'unknown' ||
      payloadAgentForPending === pending.agentType
    if (!belongsToPendingAgent || payload.state === 'working') {
      session.clearSuppressedTitleSideEffects()
      return
    }
    if (payload.state === 'done') {
      session.applyAgentCompletionSideEffects(pending.title, payload.agentType ?? pending.agentType)
      session.clearSuppressedTitleSideEffects()
      return
    }
    if (payload.state === 'waiting' || payload.state === 'blocked') {
      session.suppressNativeWindowsIdleCodexFocusReports = false
      session.queueAgentIdleTerminalModeReset()
    }
  }
  session.unregisterAgentHookTerminalLifecycle = registerAgentHookTerminalLifecycleHandler(
    session.cacheKey,
    session.handleAgentHookTerminalLifecycle
  )
  session.hasFreshPaneAgentSurface = (): boolean => {
    const entry = useAppStore.getState().agentStatusByPaneKey.get(session.cacheKey)
    if (session.isFreshActivePaneAgentEntry(entry)) {
      return true
    }
    const liveTitle = session.getLivePaneAgentTitle()
    return detectAgentStatusFromTitle(liveTitle ?? '') !== null
  }
}
