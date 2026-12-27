import {
  MAX_DASHBOARD_CARDS,
  type DashboardCard
} from '#shared/agent-status/presentation/dashboard-snapshot'
import { AGENT_STATUS_MAX_FIELD_LENGTH } from '#shared/agent-status/contracts/agent-status-field-normalization'
import { sliceAtCodeUnitLimit } from '#shared/text/surrogate-safe-text-slice'
import { getAgentRowConversationName } from '#shared/agent-status/presentation/agent-row-conversation-name'
import { parsePaneKey } from '#shared/workspace-layout/stable-pane-id'
import { terminalTreeHasLeaf } from '#shared/workspace-layout/terminal-surfaces/terminal-tab-close'
import { getAppLiveTabTitleStore } from '@/store/keyed-subscriptions/live-tab-title-store'
import { resolveAgentRowPaneLiveTitle } from '../rows/agent-row-pane-live-title'
import {
  isOwnWorkspaceKey,
  ownWorkspaceEntries
} from '@/lib/workspace/ownership/own-workspace-entries'
import { resolveAgentPaneAuthorityKey } from '@/store/slices/agent-status/pane-authority/agent-pane-authority'
import { rowOnHost } from '@/runtime/agent-orchestration/remote-row-orchestration'
import { rowIdentities } from '@/runtime/agent-orchestration/orchestration-row-identities'
import { terminalProvenance } from '@/runtime/agent-orchestration/terminal-provenance'
import { getStructuredAgentSessionTabsByPaneKey } from '@/runtime/native-chat/tab-inventory/structured-agent-session-tabs'
import { projectedStructuredChatTabName } from '@/runtime/native-chat/naming/structured-chat-tab-name'
import {
  collectActiveDashboardWorkspaces,
  dashboardCardMapWorkspaceMetadata
} from '@/store/slices/agent-status/projection/dashboard-snapshot-workspaces'
import { boundedLabel, boundedLabelOrUndefined } from './dashboard-card-labels'
import { resolveDashboardCardContext } from './dashboard-card-context'
import { dashboardCardKey } from './dashboard-card-changes'
import type { DashboardWorkspaceInputs } from './dashboard-workspace-build'

// Keep the reuse cache untrimmed so a vacancy can promote the next candidate.
export function selectDashboardCards(
  inputs: DashboardWorkspaceInputs,
  original: DashboardCard[],
  now: number,
  confirmed?: Map<string, DashboardCard>
): DashboardCard[] {
  const { state, clientHost, includeCardDetails, t } = inputs
  const local = state.runtimeAgentOrchestrationByPaneKey ?? {}
  const remote = state.remoteAgentOrchestrationByHost ?? {}
  const candidates = new Map<string, DashboardCard>()
  const suppressed = new Set<string>()
  const existing = new Map(original.map((c) => [dashboardCardKey(c), c]))
  if (Object.keys(local).length || Object.keys(remote).length) {
    const identities = rowIdentities(state),
      terminals = terminalProvenance(state)
    const chats = getStructuredAgentSessionTabsByPaneKey(state.unifiedTabsByWorktree)
    const workspaces = collectActiveDashboardWorkspaces(state, includeCardDetails)
    const byOwner = new Map<string, typeof workspaces>()
    for (const workspace of workspaces) {
      if (!isOwnWorkspaceKey(workspace.worktree.id)) {
        continue
      }
      const host = dashboardCardMapWorkspaceMetadata(
        workspace,
        null,
        undefined,
        clientHost.platform
      ).executionHostId
      const address = JSON.stringify([host, workspace.worktree.id])
      byOwner.set(address, [...(byOwner.get(address) ?? []), workspace])
    }
    const tabs = new Map<string, Set<string>>()
    for (const [id, list] of ownWorkspaceEntries(state.tabsByWorktree ?? {})) {
      for (const tab of list) {
        const owners = tabs.get(tab.id) ?? new Set<string>()
        owners.add(id)
        tabs.set(tab.id, owners)
      }
    }
    for (const [host, contexts] of [['local', local] as const, ...Object.entries(remote)]) {
      for (const [raw, dispatch] of Object.entries(contexts)) {
        if (!dispatch?.dispatchId?.trim() || !dispatch.taskId?.trim() || !dispatch.dispatchStatus) {
          continue
        }
        const key =
          host === 'local'
            ? resolveAgentPaneAuthorityKey(raw)
            : rowOnHost(host, raw, identities, terminals)
        if (!key) {
          continue
        }
        const parsed = parsePaneKey(key)
        const chat = chats.get(key)
        if (!parsed && !chat) {
          continue
        }
        const tabId = chat?.id ?? parsed?.tabId
        if (!tabId) {
          continue
        }
        const layout = state.terminalLayoutsByTabId?.[tabId]
        if (!chat && (!parsed || !terminalTreeHasLeaf(layout?.root, parsed.leafId))) {
          continue
        }
        const owner = chat
          ? identities.canonical.get(key)?.host
          : terminals.tabs.has(tabId)
            ? terminals.tabs.get(tabId)
            : terminals.ptys.get(tabId)
        if (owner !== undefined && owner !== host) {
          continue
        }
        const ids = chat ? new Set([chat.worktreeId]) : tabs.get(tabId)
        if (!ids) {
          continue
        }
        const matches = [...ids].flatMap((id) => byOwner.get(JSON.stringify([host, id])) ?? [])
        if (matches.length !== 1) {
          continue
        }
        const workspace = matches[0],
          worktree = workspace.worktree
        const tab = state.tabsByWorktree[worktree.id]?.find((item) => item.id === tabId)
        const metadata = dashboardCardMapWorkspaceMetadata(
          workspace,
          null,
          undefined,
          clientHost.platform
        )
        const identity = {
          ...metadata,
          paneKey: key,
          repoId: workspace.projectId,
          worktreeId: worktree.id
        }
        const id = dashboardCardKey(identity)
        const prior = existing.get(id)
        const entry = state.agentStatusByPaneKey.get(key)
        if (dispatch.dispatchStatus !== 'dispatched' && dispatch.dispatchStatus !== 'pending') {
          if (prior && prior.dotState !== 'done' && prior.dotState !== 'idle') {
            suppressed.add(id)
          }
          continue
        }
        if (
          prior &&
          entry?.dashboardDispatchId === dispatch.dispatchId &&
          (!entry.worktreeId || entry.worktreeId === worktree.id) &&
          (!entry.mirroredFromHostId || entry.mirroredFromHostId === host) &&
          (!entry.orchestration || entry.orchestration.dispatchId === dispatch.dispatchId) &&
          (!prior.statusDecaysAt || prior.statusDecaysAt > now)
        ) {
          existing.set(id, { ...prior, dispatchId: dispatch.dispatchId })
          continue
        }
        const last = confirmed?.get(id)
        if (
          prior &&
          entry &&
          last &&
          last.dispatchId === dispatch.dispatchId &&
          last.statusDecaysAt !== undefined &&
          last.statusDecaysAt > now &&
          ((entry.dashboardDispatchId !== undefined &&
            entry.dashboardDispatchId !== dispatch.dispatchId) ||
            entry.observation?.kind === 'snapshot' ||
            entry.restoredUnconfirmed ||
            (entry.evidenceObservedAt !== undefined &&
              entry.evidenceObservedAt < (last.statusUpdatedAt ?? 0)))
        ) {
          existing.set(id, last)
          continue
        }
        suppressed.add(id)
        const context = includeCardDetails
          ? resolveDashboardCardContext(state, workspace.repo, worktree, t)
          : undefined
        const liveTitle = getAppLiveTabTitleStore()?.terminalTitles.get(tabId)
        if (tab) {
          inputs.shownTabTitles?.set(tabId, liveTitle)
        }
        const name = chat
          ? projectedStructuredChatTabName(chat, state.chatNames)
          : tab
            ? getAgentRowConversationName(
                liveTitle === undefined ? tab : { ...tab, title: liveTitle },
                'unknown',
                state.settings?.tabAutoGenerateTitle === true,
                resolveAgentRowPaneLiveTitle(
                  layout,
                  state.runtimePaneTitlesByTabId?.[tabId],
                  parsed?.leafId,
                  undefined
                )
              )
            : undefined
        candidates.set(id, {
          ...identity,
          dispatchOnly: true,
          dispatchId: dispatch.dispatchId,
          agentType: 'unknown',
          bucket: 'idle',
          dotState: 'idle',
          tabId,
          leafId: chat ? null : (parsed?.leafId ?? null),
          ptyId: null,
          task: sliceAtCodeUnitLimit(
            dispatch.taskTitle?.trim() ?? '',
            AGENT_STATUS_MAX_FIELD_LENGTH
          ),
          repoName: boundedLabel(workspace.projectName),
          worktreeName: boundedLabel(worktree.displayName),
          conversationName: boundedLabelOrUndefined(name ?? undefined),
          workspaceStatusId: context?.workspaceStatus.id,
          workspaceStatusLabel: context?.workspaceStatus.label,
          workspaceStatusColor: context?.workspaceStatus.color,
          hasReview: context?.hasReview,
          review: context?.review,
          startedAt: 0,
          stateChangedAt: 0,
          finishedAt: null,
          unseen: false
        })
      }
    }
  }
  const cards: DashboardCard[] = []
  for (const [id, card] of existing) {
    if (suppressed.has(id)) {
      continue
    }
    const status = state.agentStatusByPaneKey.get(card.paneKey)
    if (status?.worktreeId && status.worktreeId !== card.worktreeId) {
      continue
    }
    if (status?.mirroredFromHostId && status.mirroredFromHostId !== card.executionHostId) {
      continue
    }
    if (
      (status?.orchestration?.dispatchStatus || status?.dashboardDispatchId) &&
      !card.dispatchId &&
      card.dotState !== 'done' &&
      card.dotState !== 'idle'
    ) {
      continue
    }
    cards.push(card)
    if (cards.length === MAX_DASHBOARD_CARDS) {
      break
    }
  }
  for (const key of [...candidates.keys()].sort()) {
    if (cards.length === MAX_DASHBOARD_CARDS) {
      break
    }
    cards.push(candidates.get(key)!)
  }
  return cards.length === original.length && cards.every((card, i) => card === original[i])
    ? original
    : cards
}
