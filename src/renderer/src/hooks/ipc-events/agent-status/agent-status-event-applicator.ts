import type * as AgentStatusBridge from './agent-status-bridge-types'
import { isWslHookRelayConnectionId } from '../../../../../shared/agent-hook-listener/transport/wsl-hook-relay-contract'
import { AgentHookAttributionDiagnostics } from '../../../../../shared/agent-hook-listener/state/agent-hook-attribution-diagnostics'
import { pickHostTurnEnd } from '../../../../../shared/agent-status/contracts/agent-status-types'
import type { AgentStatusIpcPayload } from '../../../../../shared/agent-status/contracts/agent-status-ipc-payload'
import { isDecorativeAgentTitleFrameChange } from '../../../../../shared/agent-status/title/agent-decorative-title-signature'
import { parsePaneKey } from '../../../../../shared/workspace-layout/stable-pane-id'
import { normalizeProgramStatusFacet } from '../../../../../shared/program-status/facet'
import { resolveAgentStatusTerminalTitle } from '@/lib/agent-status/evidence/agent-status-terminal-title'
import { track } from '@/diagnostics/telemetry/telemetry'
import { resolveAgentPaneAuthorityKey } from '@/store/slices/agent-status/pane-authority/agent-pane-authority'
import type { AgentStatusUpdate } from '@/store/slices/agent-status/contracts/agent-status-contract'
import { observeAgentHookCompletionForNotification } from '../../../components/terminal-pane/agent-completion/hook-lane/agent-hook-completion-notifications'
import { useAppStore } from '../../../store/index'
import {
  applyResolvedAgentTerminalTitleToTab,
  hasRuntimeBackedWorktreeAttribution,
  isAgentStatusForRecentlyClosedTab,
  isInheritedFromActivePane,
  isSeenHostReplay,
  resolveFallbackAgentStatusOwnership,
  resolveHookPayloadAgentType,
  shouldApplyResolvedAgentTerminalTitleToTab
} from './agent-status-routing'
import {
  createAgentStatusPaneRoutingIndex,
  resolvePaneKeyFromRoutingIndex
} from './agent-status-pane-routing-index'
import {
  normalizeAgentStatusEvent,
  normalizeAgentStatusMetadata
} from './normalize-agent-status-event'
import {
  applyProgramStatusOnlyUpdate,
  applyProviderSessionOnlyUpdate
} from './agent-status-partial-updates'

export function createAgentStatusEventApplicator(
  args: AgentStatusBridge.AgentStatusEventApplicatorArgs
): (
  data: AgentStatusIpcPayload,
  options?: AgentStatusBridge.AgentStatusApplyOptions
) => AgentStatusBridge.AgentStatusApplyResult {
  const { transientClearWatermarkByConnectionId, onUnloadedPane, onStatePushApplied } = args
  const attributionDiagnostics = new AgentHookAttributionDiagnostics()
  return (
    data: AgentStatusIpcPayload,
    options?: AgentStatusBridge.AgentStatusApplyOptions
  ): AgentStatusBridge.AgentStatusApplyResult => {
    const store = options?.batch?.transaction.getState() ?? useAppStore.getState()
    if (!store.workspaceSessionReady) {
      return 'dropped'
    }
    const authorityRestartId =
      options?.authorityRestartId ??
      (options?.replay !== true && data.agentType === 'omp' ? data.authorityRestartId : undefined)
    if (isAgentStatusForRecentlyClosedTab(store, data.paneKey, authorityRestartId)) {
      return 'dropped'
    }
    const paneKey = resolveAgentPaneAuthorityKey(data.paneKey)
    const ownerTabId = parsePaneKey(paneKey)?.tabId ?? data.tabId
    const payload = normalizeAgentStatusEvent(data)
    if (!payload) {
      return 'dropped'
    }
    const programStatus = normalizeProgramStatusFacet(data.programStatus) ?? null
    const routingIndex = options?.batch?.routingIndex ?? createAgentStatusPaneRoutingIndex(store)
    let {
      exists,
      title,
      identityTitle,
      repoConnectionId,
      repoConnectionResolved,
      owningWorktreeId,
      titleUsesTabTitle,
      tabTitle
    } = resolvePaneKeyFromRoutingIndex(routingIndex, paneKey)
    const indexedPaneExists = exists
    const projectedTitles =
      titleUsesTabTitle && ownerTabId
        ? options?.batch?.projectedTitlesByTabId.get(ownerTabId)
        : undefined
    if (projectedTitles) {
      title = projectedTitles.title
      identityTitle = projectedTitles.identityTitle
    }
    tabTitle = options?.batch?.tabTitlesByTabId.get(ownerTabId ?? '') ?? tabTitle
    if (!exists) {
      const fallback = resolveFallbackAgentStatusOwnership(data, authorityRestartId, routingIndex)
      if (fallback) {
        owningWorktreeId = fallback.owningWorktreeId
        repoConnectionId = fallback.repoConnectionId
        repoConnectionResolved = fallback.repoConnectionResolved
        exists = true
      }
    }
    if (!exists) {
      const isStatePush =
        options?.replay !== true &&
        data.programStatusOnly !== true &&
        data.providerSessionOnly !== true
      if (
        isStatePush &&
        attributionDiagnostics.shouldReport('unknown_tab_id', {
          paneKey,
          connectionId: data.connectionId,
          worktreeId: data.worktreeId
        })
      ) {
        track('agent_hook_unattributed', { reason: 'unknown_tab_id' })
      }
      const isLiveStatePush = isStatePush && data.isReplay !== true && data.observeOnly !== true
      onUnloadedPane(data, {
        announce: isLiveStatePush,
        sawWorking: isLiveStatePush && payload.state === 'working',
        authorityRestartId,
        runtimeWorktreeId:
          data.worktreeId && hasRuntimeBackedWorktreeAttribution(data) ? data.worktreeId : undefined
      })
      return 'pending'
    }
    const ownershipConnectionId = isWslHookRelayConnectionId(data.connectionId)
      ? null
      : data.connectionId
    const transientClearWatermark =
      typeof data.connectionId === 'string'
        ? transientClearWatermarkByConnectionId.get(data.connectionId)
        : undefined
    if (
      !data.paneSleep &&
      transientClearWatermark !== undefined &&
      data.receivedAt <= transientClearWatermark
    ) {
      return 'dropped'
    }
    const canAcceptPendingRemoteOwnership =
      ownershipConnectionId !== undefined &&
      ownershipConnectionId !== null &&
      !repoConnectionResolved &&
      data.worktreeId !== undefined &&
      data.worktreeId === owningWorktreeId
    if (
      ownershipConnectionId !== undefined &&
      ownershipConnectionId !== repoConnectionId &&
      !canAcceptPendingRemoteOwnership
    ) {
      return 'dropped'
    }
    const existingStatus = store.agentStatusByPaneKey.get(paneKey)
    if (indexedPaneExists) {
      attributionDiagnostics.resolved({
        paneKey,
        connectionId: data.connectionId,
        worktreeId: data.worktreeId
      })
    }
    if (data.programStatusOnly === true) {
      // Why after ownership but before staleness: the republished row keeps its old receivedAt.
      return applyProgramStatusOnlyUpdate(store, options?.batch, paneKey, programStatus)
    }
    if (existingStatus && data.receivedAt < existingStatus.updatedAt) {
      return 'dropped'
    }
    if (data.providerSessionOnly) {
      return applyProviderSessionOnlyUpdate({
        store,
        batch: options?.batch,
        data,
        paneKey,
        routing: {
          tabId: ownerTabId,
          worktreeId: data.worktreeId ?? owningWorktreeId,
          ...(ownershipConnectionId !== undefined ? { connectionId: ownershipConnectionId } : {})
        }
      })
    }
    const resolvedPayload = resolveHookPayloadAgentType(payload, identityTitle ?? title)
    const statusPayload = data.orchestration
      ? { ...resolvedPayload, orchestration: data.orchestration }
      : resolvedPayload
    const statusPayloadWithProgramStatus = {
      ...statusPayload,
      ...(data.promptInteractionKey ? { promptInteractionKey: data.promptInteractionKey } : {}),
      ...(data.restoredUnconfirmed === true ? { restoredUnconfirmed: true } : {}),
      ...(data.observation ? { observation: data.observation } : {}),
      // Why null: main stitches the pane's current facet onto every publish, so absence means cleared.
      programStatus,
      ...(data.paneSleep ? { paneSleep: data.paneSleep } : {})
    }
    if (
      existingStatus &&
      isInheritedFromActivePane(existingStatus, data, statusPayload.agentType, {
        connectionId: ownershipConnectionId,
        worktreeId: owningWorktreeId
      })
    ) {
      return 'dropped'
    }
    const terminalTitle = resolveAgentStatusTerminalTitle(statusPayload, title)
    const statusWorktreeId = data.worktreeId ?? owningWorktreeId
    const update: AgentStatusUpdate = {
      paneKey,
      payload: statusPayloadWithProgramStatus,
      terminalTitle,
      timing: {
        updatedAt: data.receivedAt,
        isReplay: data.isReplay,
        ...(data.evidenceObservedAt !== undefined
          ? { evidenceObservedAt: data.evidenceObservedAt }
          : {}),
        stateStartedAt: data.stateStartedAt,
        ...(Number.isFinite(data.turnStartedAt) ? { turnStartedAt: data.turnStartedAt } : {}),
        ...pickHostTurnEnd(data)
      },
      routing: {
        tabId: ownerTabId,
        worktreeId: statusWorktreeId,
        terminalHandle: data.terminalHandle,
        ...(ownershipConnectionId !== undefined ? { connectionId: ownershipConnectionId } : {})
      },
      metadata: normalizeAgentStatusMetadata(data, authorityRestartId)
    }
    // Why: replays are cached state, so they seed completion tracking unless they carry an unseen completion.
    const replayed =
      options?.replay === true || isSeenHostReplay(data, resolvedPayload.state, existingStatus)
    const applyPostCommitNotification = (): void => {
      if (!statusWorktreeId) {
        return
      }
      const target = {
        paneKey,
        worktreeId: statusWorktreeId,
        ...(data.observeOnly === true ? { observeOnly: true } : {}),
        ...(data.ownerWindowClosed === true ? { ownerWindowClosed: true } : {})
      }
      if (options?.sawWorking && !replayed && resolvedPayload.state !== 'working') {
        const { prompt, agentType } = resolvedPayload
        observeAgentHookCompletionForNotification({
          ...target,
          payload: { state: 'working', prompt, agentType },
          seedOnly: true
        })
      }
      if (!replayed || resolvedPayload.state === 'working') {
        observeAgentHookCompletionForNotification({
          ...target,
          payload: {
            ...resolvedPayload,
            ...(programStatus ? { programStatus } : {}),
            stateStartedAt: data.stateStartedAt,
            ...pickHostTurnEnd(data)
          },
          ...(replayed ? { seedOnly: true } : {})
        })
      }
    }
    const markApplied = (): void => {
      if (options?.replay !== true) {
        onStatePushApplied(data.paneKey)
      }
    }
    if (options?.batch) {
      if (!options.batch.transaction.apply(update)) {
        // Closed-main baseline seed may already match an earlier observeOnly working row; still seed the coordinator.
        if (data.ownerWindowClosed === true && resolvedPayload.state === 'working') {
          markApplied()
          options.batch.notificationEffects.push(applyPostCommitNotification)
          return 'applied'
        }
        return 'dropped'
      }
      markApplied()
      options.batch.notificationEffects.push(applyPostCommitNotification)
      if (
        terminalTitle &&
        shouldApplyResolvedAgentTerminalTitleToTab(store, paneKey, tabTitle, terminalTitle) &&
        ownerTabId
      ) {
        options.batch.tabTitlesByTabId.set(ownerTabId, terminalTitle)
        if (titleUsesTabTitle) {
          const titleChanges = !title || !isDecorativeAgentTitleFrameChange(title, terminalTitle)
          options.batch.projectedTitlesByTabId.set(ownerTabId, {
            title: titleChanges ? terminalTitle : title,
            identityTitle: titleChanges ? terminalTitle : identityTitle
          })
        }
      }
    } else {
      store.setAgentStatus(
        update.paneKey,
        update.payload,
        update.terminalTitle,
        update.timing,
        update.routing,
        update.metadata
      )
      applyResolvedAgentTerminalTitleToTab(useAppStore.getState(), paneKey, tabTitle, terminalTitle)
      applyPostCommitNotification()
      markApplied()
    }
    return 'applied'
  }
}
