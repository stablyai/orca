import { isOwnWorkspaceKey } from '@/lib/workspace/ownership/own-workspace-entries'
import { createNonSecureContextUuid } from '../../../../../shared/identifiers/non-secure-context-uuid'
import type { TuiAgent } from '../../../../../shared/agent-launch/catalog/tui-agent'
import { openContentTabThroughLayoutOwner } from '@/runtime/workspace-layout/intents/layout-owner-content-tab-open'
import { newGroupSplitOf } from '@/runtime/workspace-layout/commands/layout-owner-new-group-split'
import { getKnownExecutionHostIdForWorktree } from '@/lib/workspace/ownership/worktree-runtime-owner'
import { readStructuredChatTabName } from '@/runtime/native-chat/naming/structured-chat-tab-name'
import { selectExecutionHostDisplayLabel } from '@/runtime/hosts/display/execution-host-display-label'
import { useAppStore } from '@/store'

import {
  getWindowOwnershipSnapshot,
  isTabOwnedByThisWindow
} from '@/lib/workspace/ownership/window-ownership-client'
import { structuredAgentSessionTargetForHost } from '@/runtime/native-chat/session-ownership/structured-agent-session-owner'
import {
  shareIdOfSharedHostId,
  unscopeSharedFolderWorkspaceKey
} from '../../../../../shared/workspace/identity/shared-folder-workspace-id'
import type { ExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import type { Tab } from '../../../../../shared/workspace-layout/tab-groups/tab-types'

import { translate } from '@/i18n/i18n'
import { toast } from 'sonner'

import {
  linkedChatPrefix,
  readLinkedChat,
  type ChatReference,
  type ChatTabTarget
} from '@/lib/agent-session/linked-chat-reference'
import { afterPendingTab } from '@/runtime/workspace-layout/intents/layout-owner-pending-tabs'

export function targetFor(worktreeId: string, groupId: string): ChatTabTarget | null {
  return useAppStore.getState().groupsByWorktree[worktreeId]?.some((g) => g.id === groupId)
    ? { worktreeId, groupId }
    : null
}

export function linkedChatOwner(tab: Tab) {
  if (
    !isOwnWorkspaceKey(tab.worktreeId) ||
    tab.contentType !== 'agent-session' ||
    !tab.agentSessionAgent ||
    unscopeSharedFolderWorkspaceKey(tab.worktreeId) !== tab.worktreeId
  ) {
    return null
  }
  const owner = tab.executionHostId
  return owner &&
    !shareIdOfSharedHostId(owner) &&
    structuredAgentSessionTargetForHost(owner) &&
    isTabOwnedByThisWindow(tab.worktreeId, tab.id, owner, getWindowOwnershipSnapshot())
    ? owner
    : null
}

export function unavailable() {
  toast.error(
    translate(
      'linkedChat.unavailable',
      'This chat is unavailable. Open it in its original workspace first.'
    )
  )
}

export function openLinkedChat(target: ChatTabTarget, tab: Tab, owner: ExecutionHostId) {
  const { worktreeId, groupId } = target
  const state = useAppStore.getState()
  const destinationHost = getKnownExecutionHostIdForWorktree(state, worktreeId)
  if (
    !isOwnWorkspaceKey(worktreeId) ||
    !destinationHost ||
    !targetFor(worktreeId, groupId) ||
    linkedChatOwner(tab) !== owner ||
    !state.unifiedTabsByWorktree[tab.worktreeId]?.some(
      (t) => t.id === tab.id && t.entityId === tab.entityId && linkedChatOwner(t) === owner
    )
  ) {
    return unavailable()
  }
  const show = (id: string) => {
    const state = useAppStore.getState()
    const placed = state.unifiedTabsByWorktree[worktreeId]?.find((t) => t.id === id)
    if (!placed) {
      return unavailable()
    }
    if (placed.groupId !== groupId && targetFor(worktreeId, groupId)) {
      state.moveUnifiedTabToGroup(id, groupId, { activate: true })
    } else {
      state.focusGroup(worktreeId, placed.groupId)
      state.activateTab(id, { worktreeId })
      state.setActiveTabType('agent-session', worktreeId)
    }
  }
  if (worktreeId === tab.worktreeId) {
    return unavailable()
  }
  if (
    shareIdOfSharedHostId(destinationHost) ||
    unscopeSharedFolderWorkspaceKey(worktreeId) !== worktreeId
  ) {
    return unavailable()
  }
  const existing = state.unifiedTabsByWorktree[worktreeId]?.find((candidate) => {
    const ref = readLinkedChat(candidate)
    return (
      ref &&
      ref.id === tab.id &&
      ref.source === tab.worktreeId &&
      ref.owner === owner &&
      ref.session === tab.entityId
    )
  })
  if (existing) {
    return show(existing.id)
  }
  // Reuse the layout's recordless room slot so closing it cannot retire the
  // source agent session. Only the client that created the link can resolve it.
  const id = createNonSecureContextUuid()
  const entityId = linkedChatPrefix + id
  const ref: ChatReference = {
    owner,
    source: tab.worktreeId,
    id: tab.id,
    session: tab.entityId,
    destination: worktreeId,
    destinationHost
  }
  try {
    localStorage.setItem(entityId, JSON.stringify(ref))
  } catch {
    return unavailable()
  }
  const label = `${selectExecutionHostDisplayLabel(state, owner, { t: translate })} · ${
    readStructuredChatTabName(tab, state) || tab.agentSessionAgent || 'Chat'
  }`
  const drawHere = () =>
    state.createUnifiedTab(worktreeId, 'room', {
      id,
      entityId,
      executionHostId: destinationHost,
      label,
      targetGroupId: groupId
    }).id
  const sent = openContentTabThroughLayoutOwner(state, {
    worktreeId,
    entityId,
    command: {
      type: 'openRoomTab',
      tabId: id,
      botGroupId: entityId,
      groupId,
      ...newGroupSplitOf(state, worktreeId, groupId, id)
    },
    facts: { label },
    shown: show,
    drawHere
  })
  if (!sent) {
    show(drawHere())
    return
  }
  afterPendingTab(id, (shown) => {
    if (!shown) {
      localStorage.removeItem(entityId)
      unavailable()
    }
  })
}
export async function startLinkedChat(
  target: ChatTabTarget,
  source: string,
  owner: ExecutionHostId,
  agent: TuiAgent
) {
  const [
    { planAgentSessionLaunch },
    { worktreeLaunchWorkspace },
    { beginStructuredAgentSessionProvisionalLaunch }
  ] = await Promise.all([
    import('@/lib/agent-session/launch/routing/agent-session-launch-plan'),
    import('@/lib/agent-session/launch/routing/agent-launch-route-input'),
    import('@/lib/agent-session/structured-agent-session-provisional-tab')
  ])
  const state = useAppStore.getState()
  if (
    getKnownExecutionHostIdForWorktree(state, source) !== owner ||
    !targetFor(target.worktreeId, target.groupId)
  ) {
    return unavailable()
  }
  const plan = planAgentSessionLaunch(state, {
    requestId: createNonSecureContextUuid(),
    agent,
    workspace: worktreeLaunchWorkspace(source),
    requestedSurface: 'chat',
    selectedExecutionHostId: owner
  })
  if (plan.executionHostId !== owner || plan.route !== 'structured-native-chat') {
    return unavailable()
  }
  const launch = beginStructuredAgentSessionProvisionalLaunch({
    plan,
    activate: false,
    hooks: { activate: false },
    target: { worktreeId: source, executionHostId: owner },
    onHostDeclined: () => ({ opened: false })
  })
  if (!launch) {
    return unavailable()
  }
  const result = await launch.settlement
  if (result.kind !== 'structured') {
    return unavailable()
  }
  const tab = useAppStore
    .getState()
    .unifiedTabsByWorktree[source]?.find(
      (t) => t.entityId === result.sessionId && linkedChatOwner(t) === owner
    )
  if (tab) {
    openLinkedChat(target, tab, owner)
  } else {
    unavailable()
  }
}
