import {
  normalizeMobileSessionTabSelection,
  selectMobileSessionTab
} from '../layout/mobile-session-tab-selection'
import type { OrcaRuntimeService } from '../../orca-runtime'
import type { RuntimeMobileSessionAgentTab } from '../../../../shared/remote-runtime/session-graph/runtime-mobile-session-tab-contracts'
import type { RuntimeMobileSessionTabsSnapshot } from '../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import { defaultAgentChatLabel } from '../../../../shared/agent-session/conversation-naming/agent-session-chat-label'
import { getHeadlessMobileSessionGroupId } from '../../terminal/surface/mobile-session-layout-projection'
import type { StructuredSessionSurface } from '../../agent-session/lifecycle/structured-agent-session-close'
import type { StructuredAgentId } from '../../../../shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle'
import { insertTabIdIntoOrder } from '../../../../shared/workspace-layout/tab-groups/tab-order'
import {
  chatTabId,
  resolveChatTabPlacement,
  type ChatTabPlacement
} from './agent-session-tab-layout'
import { getStructuredAgentSessionHost } from '../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { mobileChatTabId, newReopenedChatTabId } from './agent-session-tab-identity'
import { isReopenedChatTabId } from '../../../../shared/agent-session/view/structured-agent-session-host-tab-id'
import type { MainSessionTabRows } from '../layout/main-session-tab-rows'
import { withMainTabOrder } from '../layout/main-session-tab-order'

export type StructuredSessionTabPublicationInput = {
  workspaceId: string
  sessionId: string
  agent: StructuredAgentId
  activate: boolean
  navigation?: 'caller'
  capture?: (surface: StructuredSessionSurface) => void
  workspaceAuthority?: {
    writerFence?: Int32Array
    check(): void
    current(): boolean
    committed(): void
    saving(work: Promise<void>): void
  }
  notify?: boolean
  /** The host tab id a create reserved; a session that already has a tab keeps its own. */
  tabId?: string
  /** This machine's window made the create; its own open places the tab. */
  placedByWindow?: boolean
  /** Where the creating paired client opens the chat. */
  placement?: { groupId?: string; afterTabId?: string }
}

/** Caller opens require a committed lifetime; legacy opens retain their best-effort Retry surface. */
export async function admitStructuredSessionTabPublication(
  input: Pick<
    StructuredSessionTabPublicationInput,
    'sessionId' | 'tabId' | 'navigation' | 'workspaceAuthority'
  >,
  restore: () => Promise<void>
): Promise<{ tabId: string; current: string | null; eligible: () => boolean }> {
  let host = getStructuredAgentSessionHost()
  let tabId = input.tabId ?? chatTabId(input.sessionId)
  let committed = false
  if (input.navigation === 'caller') {
    await restore()
    host = getStructuredAgentSessionHost()
    if (!host) {
      throw new Error('Chat tab inventory is unavailable')
    }
    await host.setSessionTabVisibility(input.sessionId, true, newReopenedChatTabId(), {
      writerFence: input.workspaceAuthority?.writerFence,
      check: () => input.workspaceAuthority?.check(),
      capture: (winner) => {
        if (winner) {
          tabId = winner
        }
      }
    })
    committed = true
    input.workspaceAuthority?.committed()
    if (!tabId || host.getSessionTabId(input.sessionId) !== tabId) {
      throw new Error('Chat tab publication was superseded')
    }
  } else if (typeof host?.setSessionTabVisibility === 'function') {
    // Restore-index failures (newer records/disk errors) are reported without preventing tab open.
    const openingHost = host
    await openingHost
      .setSessionTabVisibility(input.sessionId, true, input.tabId, {
        check: () => input.workspaceAuthority?.check(),
        capture: (winner) => {
          if (winner) {
            tabId = winner
          }
        }
      })
      .then(() => {
        committed = true
        input.workspaceAuthority?.committed()
      })
      .catch((error: unknown) => {
        input.workspaceAuthority?.check()
        openingHost.deps.logger.warn('recording an opened chat tab failed', {
          scope: 'tab-visibility-open',
          sessionId: input.sessionId,
          error
        })
      })
  }
  const current = host?.getSessionTabId(input.sessionId)
  if (isReopenedChatTabId(tabId) ? current !== tabId : current && isReopenedChatTabId(current)) {
    throw new Error('Chat tab publication was superseded')
  }
  const authority = host
  const eligible = () => {
    if (
      input.workspaceAuthority?.current() === false ||
      getStructuredAgentSessionHost() !== authority
    ) {
      return false
    }
    const winner = authority?.getSessionTabId(input.sessionId)
    return committed
      ? winner === tabId
      : isReopenedChatTabId(tabId)
        ? winner === tabId
        : !winner || winner === tabId
  }
  return { tabId, current: current ?? null, eligible }
}

export type StructuredSessionRawPublicationInput = Pick<
  StructuredSessionTabPublicationInput,
  | 'workspaceId'
  | 'sessionId'
  | 'agent'
  | 'activate'
  | 'notify'
  | 'tabId'
  | 'placement'
  | 'placedByWindow'
> & {
  eligible?: () => boolean
  savedOrder?: MainSessionTabRows
  /** A list whose chat rows keep their own ids (a teammate's), never the host's tab table's. */
  rowId?: string
}

export function projectStructuredSessionTab(
  runtime: Pick<
    OrcaRuntimeService,
    'mobileSessionTabsByWorktree' | 'storeMobileSessionSnapshot' | 'reopenClosedMobileSessionTab'
  > &
    Partial<
      Pick<
        OrcaRuntimeService,
        | 'resolveLocalStructuredSessionSnapshotWorktreeId'
        | 'hydrateHeadlessMobileSessionTabsFromWorkspaceSession'
      >
    >,
  input: StructuredSessionRawPublicationInput,
  emit: (snapshot: RuntimeMobileSessionTabsSnapshot) => void
): void {
  const snapshotWorktreeId =
    runtime.resolveLocalStructuredSessionSnapshotWorktreeId?.(input.workspaceId) ??
    input.workspaceId
  // Hydrate persisted terminals/editors before seeding a first chat snapshot on a windowless host.
  // A teammate's own list (`rowId`) hydrates through PersonChatTabs before projecting.
  if (
    !input.rowId &&
    input.eligible?.() !== false &&
    !runtime.mobileSessionTabsByWorktree.get(snapshotWorktreeId)?.tabs.length
  ) {
    runtime.hydrateHeadlessMobileSessionTabsFromWorkspaceSession?.(snapshotWorktreeId)
  }
  const existing = runtime.mobileSessionTabsByWorktree.get(snapshotWorktreeId)
  const id =
    input.rowId ??
    (input.tabId && isReopenedChatTabId(input.tabId)
      ? input.tabId
      : mobileChatTabId(input.sessionId))
  if (existing?.tabs.some((tab) => tab.id === id)) {
    // Background republish does not write/emit; healing missing client mirrors needs activate or explicit republish.
    if (!input.activate) {
      if (input.eligible?.() === false) {
        throw new Error('Chat tab publication was superseded')
      }
      const current = existing.tabs.find((tab) => tab.id === id)
      if (current?.type !== 'agent-session') {
        return
      }
      // The publication may have captured `input.agent` before awaiting admission, so prefer
      // the live provider record to avoid overwriting a newer harness switch.
      const recordAgent = getStructuredAgentSessionHost()?.deps?.store?.getConversation(
        input.sessionId
      )?.provider
      const nextAgent = recordAgent ?? input.agent
      if (current.agent === nextAgent) {
        return
      }
      // A harness switch re-projects this tab with the new agent; refresh the stored agent so
      // consumers of the mobile tab list stop showing the previous harness. Keep a saved
      // conversation name; only a tab still carrying the default label follows the new agent.
      const nextTitle =
        current.title === defaultAgentChatLabel(current.agent)
          ? defaultAgentChatLabel(nextAgent)
          : current.title
      const snapshot: RuntimeMobileSessionTabsSnapshot = {
        ...existing,
        snapshotVersion: existing.snapshotVersion + 1,
        tabs: existing.tabs.map((tab) =>
          tab.id === id && tab.type === 'agent-session'
            ? { ...tab, agent: nextAgent, title: nextTitle }
            : tab
        )
      }
      const stored = runtime.storeMobileSessionSnapshot(
        snapshotWorktreeId,
        normalizeMobileSessionTabSelection(snapshot)
      )
      if (input.notify !== false) {
        emit(stored)
      }
      return
    }
    const priorGroups = existing.tabGroups ?? []
    const groupId =
      priorGroups.find((group) => group.tabOrder.includes(id))?.id ??
      (priorGroups.some((group) => group.id === existing.activeGroupId)
        ? existing.activeGroupId
        : priorGroups[0]?.id)
    const snapshot: RuntimeMobileSessionTabsSnapshot = {
      ...existing,
      snapshotVersion: existing.snapshotVersion + 1,
      activeGroupId: groupId ?? existing.activeGroupId,
      activeTabId: id,
      activeTabType: 'agent-session',
      ...(existing.tabGroups !== undefined
        ? {
            tabGroups: priorGroups.map((group) =>
              group.id === groupId ? { ...group, activeTabId: id } : group
            )
          }
        : {}),
      tabs: existing.tabs.map((tab) => ({ ...tab, isActive: tab.id === id }))
    }
    if (input.eligible?.() === false) {
      throw new Error('Chat tab publication was superseded')
    }
    const stored = runtime.storeMobileSessionSnapshot(
      snapshotWorktreeId,
      normalizeMobileSessionTabSelection(snapshot)
    )
    if (input.notify !== false) {
      emit(stored)
    }
    return
  }
  const navigation = existing ?? input.savedOrder
  const priorGroups = navigation?.tabGroups ?? [
    {
      id: getHeadlessMobileSessionGroupId(snapshotWorktreeId),
      activeTabId: navigation?.activeTabId ?? null,
      tabOrder: []
    }
  ]
  // Why: the window can list the chat before main restores its row; keep the place it gave it.
  const listingGroupId = priorGroups.find((group) => group.tabOrder.includes(id))?.id
  // Saved owners supply their applied order; only window owners decide placement here.
  const placement: ChatTabPlacement = input.savedOrder
    ? {
        groupId: input.savedOrder.tabGroups?.find((group) => group.tabOrder.includes(id))?.id
      }
    : resolveChatTabPlacement(
        priorGroups,
        existing?.activeGroupId ?? undefined,
        input.placement,
        existing?.tabs.flatMap((row) => (row.type === 'agent-session' ? [row] : []))
      )
  const appendToGroup =
    !input.savedOrder && !listingGroupId && !input.placedByWindow && !placement.afterTabId
  const tab: RuntimeMobileSessionAgentTab = {
    type: 'agent-session',
    id,
    title: defaultAgentChatLabel(input.agent),
    sessionId: input.sessionId,
    agent: input.agent,
    ...(appendToGroup ? { appendToGroup: true as const } : {}),
    isActive: input.activate
  }
  const tabs = [...(existing?.tabs ?? [])].map((candidate) => ({
    ...candidate,
    isActive: input.activate ? false : candidate.isActive
  }))
  tabs.push(tab)
  const groupId =
    (input.savedOrder ? placement.groupId : (listingGroupId ?? placement.groupId)) ??
    priorGroups[0]?.id ??
    getHeadlessMobileSessionGroupId(snapshotWorktreeId)
  const tabGroups = priorGroups.map((group) =>
    group.id === groupId
      ? {
          ...group,
          activeTabId: input.activate ? id : group.activeTabId,
          tabOrder: listingGroupId
            ? group.tabOrder
            : insertTabIdIntoOrder(group.tabOrder, tabs, id, false, placement.afterTabId)
        }
      : group
  )
  const snapshot: RuntimeMobileSessionTabsSnapshot = {
    worktree: snapshotWorktreeId,
    publicationEpoch: existing?.publicationEpoch ?? `structured:${Date.now().toString(36)}`,
    snapshotVersion: (existing?.snapshotVersion ?? 0) + 1,
    activeGroupId: input.activate ? groupId : navigation ? navigation.activeGroupId : groupId,
    activeTabId: input.activate ? id : (navigation?.activeTabId ?? null),
    activeTabType: input.activate ? 'agent-session' : (navigation?.activeTabType ?? null),
    ...(navigation?.tabGroups !== undefined || !existing ? { tabGroups } : {}),
    ...(existing?.tabGroupLayout ? { tabGroupLayout: existing.tabGroupLayout } : {}),
    tabs
  }
  if (input.eligible?.() === false) {
    throw new Error('Chat tab publication was superseded')
  }
  // A reopened chat returns under its old id; clients that missed its close would otherwise keep hiding it.
  runtime.reopenClosedMobileSessionTab(snapshotWorktreeId, id)
  const selected = input.savedOrder
    ? withMainTabOrder(snapshot, input.savedOrder, input.activate ? tab : undefined)
    : input.activate
      ? selectMobileSessionTab(snapshot, tab)
      : normalizeMobileSessionTabSelection(snapshot)
  const stored = runtime.storeMobileSessionSnapshot(snapshotWorktreeId, selected)
  if (input.notify !== false) {
    emit(stored)
  }
}
