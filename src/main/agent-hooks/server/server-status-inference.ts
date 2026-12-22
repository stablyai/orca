import { AgentHookServerQuestionAnswered } from './server-question-answered'
import { lumoRowAfterInputWaitChange } from '../../../shared/agent-hook-listener/providers/lumo/lumo-events'
import type { RemoteAgentInterruptDispatch } from '../../../shared/agent-hook-listener/transport/agent-hook-interrupt-reconciliation'
import { markClaudeLeadTurnDone } from '../../../shared/agent-hook-listener/providers/claude/lifecycle/claude-roster-state'
import {
  isAgentInterruptInputIntent,
  isNavigationEscapeIntent,
  requiresDoubleEscapeInterrupt,
  shouldIgnoreInterruptIntent,
  type AgentInterruptInferenceRequest
} from '../../../shared/agent-status/lifecycle/agent-interrupt-intent'
import { isAskUserQuestionTool } from '../../../shared/agent-status/lifecycle/agent-question-answered-intent'
import {
  claudeSoleAwaitedPermissionCall,
  type ClaudeToolCall
} from '../../../shared/agent-hook-listener/claude-tool-request-identity'
import { isClaudePluginToolUseId } from '../../../shared/agent-hook-listener/providers/claude/lifecycle/claude-tool-events'
import { AGENT_STATUS_STALE_AFTER_MS } from '../../../shared/agent-status/contracts/agent-status-freshness'
import type { AgentType } from '../../../shared/agent-status/contracts/agent-status-types'
import { isServerRow, type EnrichedAgentHookEventPayload } from './server-types'
import { equivalentInterruptAgentType, isValidPaneKey } from './server-status-identity'

import { foldMainAgentWithRowChildWork } from '../../../shared/agent-hook-listener/state/agent-hook-row-child-work-fold'
import {
  ClaudeTerminalInterruptTracker,
  type ClaudeTerminalEvidence
} from '../../../shared/agent-hook-listener/providers/claude/lifecycle/claude-terminal-interrupt'
import {
  ClaudePermissionDismissalCheck,
  clearDismissedClaudePermissionState
} from './claude-permission-dismissal-check'

export abstract class AgentHookServerStatusInference extends AgentHookServerQuestionAnswered {
  private remoteInterruptListeners = new Set<(command: RemoteAgentInterruptDispatch) => void>()
  protected readonly claudePermissionDismissals = new ClaudePermissionDismissalCheck(this.state, {
    isActive: (paneKey) =>
      this.statusHooksEnabled && !this.terminalPaneLifecycle?.isStopping(paneKey),
    soleLeadPermissionCallId: (paneKey) => this.claudeLeadPermissionCall(paneKey)?.toolUseId,
    onUserStopped: (row, toolUseId) => this.settleClaudeDismissedPermission(row, toolUseId)
  })

  subscribeRemoteInterruptRequests(
    listener: (command: RemoteAgentInterruptDispatch) => void
  ): () => void {
    this.remoteInterruptListeners.add(listener)
    return () => this.remoteInterruptListeners.delete(listener)
  }

  private readonly claudeTerminalInterrupts = new ClaudeTerminalInterruptTracker(
    (paneKey) => {
      const row = this.state.lastStatusByPaneKey.get(paneKey)
      // Remote evidence is adjudicated by the relay that owns its input and live output.
      return row?.connectionId ? undefined : row
    },
    (row) => {
      if (!isServerRow(row)) {
        return
      }
      this.applyInterruptInference(
        {
          paneKey: row.paneKey,
          intent: 'plain-escape',
          baselineUpdatedAt: row.receivedAt,
          baselineStateStartedAt: row.stateStartedAt,
          baselinePrompt: row.payload.prompt,
          baselineAgentType: 'claude'
        },
        true
      )
    },
    {
      awaitedCall: (row) => this.claudeLeadPermissionCall(row.paneKey)?.toolUseId,
      approved: (row) => {
        if (!isServerRow(row)) {
          return
        }
        this.inferQuestionAnswered({
          paneKey: row.paneKey,
          baselineUpdatedAt: row.receivedAt,
          baselineStateStartedAt: row.stateStartedAt,
          baselinePrompt: row.payload.prompt,
          baselineAgentType: 'claude',
          claudePermissionApproval: true
        })
      },
      dismissed: (row, toolUseId) => {
        if (isServerRow(row)) {
          this.claudePermissionDismissals.schedule(row, toolUseId)
        }
      },
      cancelDismissal: (paneKey) => this.claudePermissionDismissals.cancel(paneKey)
    }
  )

  protected clearClaudePermissionDismissalCheck(paneKey: string): void {
    this.claudePermissionDismissals.cancel(paneKey)
  }

  protected clearAllClaudeTerminalEvidence(): void {
    this.claudePermissionDismissals.clearAll()
    this.claudeTerminalInterrupts.clear()
  }

  /** The lead's own permission call awaiting the user alone; a plugin's can outlive the lead's turn. */
  private claudeLeadPermissionCall(paneKey: string): ClaudeToolCall | null {
    const call = claudeSoleAwaitedPermissionCall(this.state, paneKey)
    // A sibling subagent's hook can restate the lead's wait, so ownership comes from the call.
    return call && call.toolAgentId === undefined && !isClaudePluginToolUseId(call.toolUseId)
      ? call
      : null
  }

  private settleClaudeDismissedPermission(
    existing: EnrichedAgentHookEventPayload,
    toolUseId: string
  ): void {
    const wasWaiting = existing.payload.state === 'waiting'
    clearDismissedClaudePermissionState(this.state, existing.paneKey, toolUseId, wasWaiting)
    // A waiting row whose pane still has a working subagent restates to working; bypass the permission hold.
    this.settlingClaudePermission = wasWaiting
    try {
      this.settleTurnWithoutStop(existing, 'cancellation')
    } finally {
      this.settlingClaudePermission = false
    }
  }

  observeClaudeTerminalEvidence(paneKey: string, evidence: ClaudeTerminalEvidence): void {
    if (evidence.kind === 'input') {
      if (evidence.fromUser && evidence.data.length > 0) {
        this.clearSystemSessionQueryEnding()
      }
      this.programStatusFacets.noteInput(paneKey)
    }
    this.claudeTerminalInterrupts.observe(paneKey, evidence)
  }

  observeLumoInputWaitChange(paneKey: string, state: 'waiting' | 'working'): void {
    const row = lumoRowAfterInputWaitChange(this.state, paneKey, state)
    if (row) {
      this.applyRestatedStatus(row)
    }
  }

  inferInterrupt(request: AgentInterruptInferenceRequest): boolean {
    return this.applyInterruptInference(request, false)
  }

  private applyInterruptInference(
    request: AgentInterruptInferenceRequest,
    claudeNativeTitleConfirmed: boolean
  ): boolean {
    if (!isValidPaneKey(request.paneKey)) {
      return false
    }
    if (!isAgentInterruptInputIntent(request.intent)) {
      return false
    }
    const existing = this.state.lastStatusByPaneKey.get(request.paneKey) as
      | EnrichedAgentHookEventPayload
      | undefined
    if (!existing) {
      return false
    }
    if (existing.providerSessionOnly) {
      return false
    }
    // Restored work needs live confirmation before inference can settle it.
    if (existing.restoredUnconfirmed) {
      return false
    }
    const payload = existing.payload
    const agentType: AgentType | undefined = payload.agentType
    if (shouldIgnoreInterruptIntent(agentType, request.intent)) {
      return false
    }
    // These TUIs use one Escape for navigation; only a double Escape proves cancel intent.
    if (requiresDoubleEscapeInterrupt(agentType, request.intent) && request.inputCount !== 2) {
      return false
    }
    const dismissesClaudeQuestion =
      agentType === 'claude' &&
      request.intent === 'plain-escape' &&
      payload.state === 'waiting' &&
      isAskUserQuestionTool(payload.toolName)
    if (dismissesClaudeQuestion) {
      return this.inferQuestionAnswered(request)
    }
    // Match the baseline so delayed inference cannot overwrite a newer hook.
    if (
      payload.state !== 'working' ||
      !equivalentInterruptAgentType(agentType, request.baselineAgentType) ||
      payload.prompt !== request.baselinePrompt ||
      existing.receivedAt !== request.baselineUpdatedAt ||
      existing.stateStartedAt !== request.baselineStateStartedAt ||
      Date.now() - existing.receivedAt > AGENT_STATUS_STALE_AFTER_MS
    ) {
      return false
    }
    // Enforce navigation exclusions here too; direct requests can bypass the renderer.
    if (
      isNavigationEscapeIntent(agentType, request.intent) &&
      !(agentType === 'claude' && claudeNativeTitleConfirmed)
    ) {
      return false
    }
    const childWorkEvidenced =
      payload.subagents?.some((subagent) => subagent.state !== 'idle') === true ||
      (agentType === 'claude' &&
        (this.state.claudeRunningNonAgentTasksByPaneKey.has(existing.paneKey) ||
          this.state.claudeActiveSessionCronPaneKeys.has(existing.paneKey)))
    // Ctrl+C at an idle main prompt cannot cancel child work; older peers use the child-evidence guard.
    if (payload.mainAgent ? payload.mainAgent.state !== 'working' : childWorkEvidenced) {
      return false
    }
    const inferred = this.settleTurnWithoutStop(existing, 'cancellation')
    if (!inferred) {
      return false
    }
    if (
      agentType === 'claude' &&
      request.intent === 'ctrl-c' &&
      existing.connectionId &&
      existing.hostTurnRevision &&
      existing.providerSession
    ) {
      const command: RemoteAgentInterruptDispatch = {
        connectionId: existing.connectionId,
        request: {
          paneKey: existing.paneKey,
          hostTurnRevision: existing.hostTurnRevision,
          launchToken: existing.launchToken,
          providerSession: existing.providerSession,
          intent: 'ctrl-c'
        }
      }
      for (const listener of this.remoteInterruptListeners) {
        try {
          listener(command)
        } catch (error) {
          console.warn('[agent-hooks] remote interrupt dispatch failed', error)
        }
      }
    }
    console.debug('[agent-hooks] inferred interrupted agent status', {
      paneKey: inferred.paneKey,
      agentType,
      intent: request.intent
    })
    return true
  }

  /** A prompt hook blocked Claude's prompt (its claimed run rested with no result), so no Stop follows. */
  protected settleClaudePromptBlocked(row: EnrichedAgentHookEventPayload): void {
    if (
      this.programStatusFacets.claimedRunRestedWithoutResult(row.paneKey, 'claude') &&
      // Relayed interrupts are adjudicated on the relay, which sees the input this host does not.
      !row.connectionId &&
      this.state.lastStatusByPaneKey.get(row.paneKey) === row &&
      row.payload.agentType === 'claude' &&
      row.payload.mainAgent?.state === 'working' &&
      !row.restoredUnconfirmed &&
      !row.providerSessionOnly
    ) {
      this.settleTurnWithoutStop(row)
    }
  }

  /** End a working main-agent turn whose Stop hook never comes; cancellation marks an interrupt. */
  private settleTurnWithoutStop(
    existing: EnrichedAgentHookEventPayload,
    outcome?: 'cancellation'
  ): EnrichedAgentHookEventPayload | undefined {
    if (this.terminalPaneLifecycle?.isStopping(existing.paneKey)) {
      return undefined
    }
    const { payload } = existing
    const agentType = payload.agentType
    // Update local producer records too, or later child hooks revive stale work; remote records belong to the relay.
    const local =
      agentType === 'claude' && !existing.connectionId
        ? markClaudeLeadTurnDone(this.state, existing.paneKey, outcome)
        : undefined
    const relayed =
      agentType === 'claude' && existing.connectionId
        ? foldMainAgentWithRowChildWork('done', existing)
        : undefined
    const state = local?.state ?? relayed?.stateName ?? 'done'
    const workingMode = local?.workingMode ?? relayed?.workingMode
    return this.applyRestatedStatus({
      paneKey: existing.paneKey,
      tabId: existing.tabId,
      worktreeId: existing.worktreeId,
      connectionId: existing.connectionId,
      providerSession: existing.providerSession,
      launchToken: existing.launchToken,
      hostTurnRevision: existing.hostTurnRevision,
      source: existing.source,
      // Retain shell evidence so restart can seed the cancelled main agent and later settle drained children.
      ...(existing.claudeRunningNonAgentTask !== undefined
        ? { claudeRunningNonAgentTask: existing.claudeRunningNonAgentTask }
        : {}),
      payload: {
        state,
        claudeTaskWakeupPending:
          state !== 'done'
            ? local
              ? local.claudeTaskWakeupPending
              : payload.claudeTaskWakeupPending
            : undefined,
        ...(workingMode ? { workingMode } : {}),
        prompt: payload.prompt,
        agentType,
        ...(payload.model ? { model: payload.model } : {}),
        // Older readers use interrupted on done rows; monitoring rows keep cancellation on mainAgent.outcome.
        ...(state === 'done' && outcome ? { interrupted: true } : {}),
        // Idle children remain display state across inferred cancellation.
        ...(payload.subagents ? { subagents: payload.subagents } : {}),
        mainAgent: local?.mainAgent ?? {
          state: 'done',
          ...(outcome ? { outcome } : {}),
          stateStartedAt: Date.now()
        }
      }
    })
  }
}
