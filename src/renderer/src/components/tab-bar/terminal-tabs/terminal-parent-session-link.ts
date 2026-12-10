import { useCallback, useEffect } from 'react'
import { useAppStore } from '@/store'
import { useStructuredChatTabNaming } from '@/runtime/native-chat/naming/structured-conversation-name'
import { structuredAgentSessionTargetForTab } from '@/runtime/native-chat/session-ownership/structured-agent-session-owner'
import { resolveStructuredSessionOrcaSessionId } from '@/runtime/native-chat/orchestration/structured-session-orca-session-id'
import { activateAndRevealWorkspace } from '@/lib/workspace/activation/worktree-activation'
import { activateStructuredAgentSessionTab } from '@/lib/agent-session/structured-agent-session-tab-activation'
import {
  ownWorkspaceEntries,
  ownWorkspaceValues
} from '@/lib/workspace/ownership/own-workspace-entries'
import type { TabBarItem } from '../model/tab-bar-item-model'
import { parseOrcaSessionReference } from '../../../../../shared/agent-session/identity/orca-session-address'
import { defaultAgentChatLabel } from '../../../../../shared/agent-session/conversation-naming/agent-session-chat-label'
import type { Tab } from '../../../../../shared/workspace-layout/tab-groups/tab-types'
import {
  recordSessionLineageAlias,
  useLiveSessionIdForParentRoot
} from '../../native-chat/tools/tasks/dock/session-bound-terminals'

export type TerminalParentSessionLink = {
  sessionId: string
  title: string
  canJump: boolean
  onJump: () => void
}

function findParentChatTab(
  unifiedTabsByWorktree: Record<string, Tab[]>,
  preferredWorktreeId: string,
  candidateIds: readonly string[]
): (Tab & { contentType: 'agent-session' }) | undefined {
  if (candidateIds.length === 0) {
    return undefined
  }
  const preferred = unifiedTabsByWorktree[preferredWorktreeId]
  const inWorktree = preferred?.find(
    (tab): tab is Tab & { contentType: 'agent-session' } =>
      tab.contentType === 'agent-session' && candidateIds.includes(tab.entityId)
  )
  if (inWorktree) {
    return inWorktree
  }
  for (const tabs of ownWorkspaceValues(unifiedTabsByWorktree)) {
    const found = tabs.find(
      (tab): tab is Tab & { contentType: 'agent-session' } =>
        tab.contentType === 'agent-session' && candidateIds.includes(tab.entityId)
    )
    if (found) {
      return found
    }
  }
  return undefined
}

/** Convenience wrapper accepting a TabBarItem so callers stay concise. */
export function useTerminalParentSessionLinkForItem(
  worktreeId: string,
  item: TabBarItem
): TerminalParentSessionLink | undefined {
  return useTerminalParentSessionLink(
    worktreeId,
    item.type === 'terminal' ? item.data.parentSessionId : undefined,
    item.type === 'terminal' ? item.data.parentSessionTitle : undefined
  )
}

/** Resolve the owning chat session's live name (or saved snapshot) and jump action for a `--parent-session` terminal tab. */
export function useTerminalParentSessionLink(
  worktreeId: string,
  parentSessionId: string | undefined,
  savedParentTitle?: string
): TerminalParentSessionLink | undefined {
  const liveAliasId = useLiveSessionIdForParentRoot(parentSessionId)
  const parentTab = useAppStore((state) => {
    if (!parentSessionId) {
      return undefined
    }
    const candidates =
      liveAliasId && liveAliasId !== parentSessionId
        ? [liveAliasId, parentSessionId]
        : [parentSessionId]
    return findParentChatTab(state.unifiedTabsByWorktree, worktreeId, candidates)
  })
  const openChatCount = useAppStore((state) => {
    if (!parentSessionId || parentTab) {
      return 0
    }
    let count = 0
    for (const tabs of ownWorkspaceValues(state.unifiedTabsByWorktree)) {
      for (const tab of tabs) {
        if (tab.contentType === 'agent-session') {
          count += 1
        }
      }
    }
    return count
  })
  useEffect(() => {
    if (!parentSessionId || parentTab || openChatCount === 0) {
      return
    }
    let cancelled = false
    const state = useAppStore.getState()
    const preferred = state.unifiedTabsByWorktree[worktreeId] ?? []
    const otherTabs = ownWorkspaceEntries(state.unifiedTabsByWorktree)
      .filter(([id]) => id !== worktreeId)
      .flatMap(([, tabs]) => tabs)
    const chatTabs = [...preferred, ...otherTabs].filter(
      (tab): tab is Tab & { contentType: 'agent-session' } => tab.contentType === 'agent-session'
    )
    for (const tab of chatTabs) {
      const target = structuredAgentSessionTargetForTab(state, tab) ?? { kind: 'local' as const }
      void resolveStructuredSessionOrcaSessionId(target, tab.entityId)
        .then((address) => {
          if (cancelled) {
            return
          }
          const root = parseOrcaSessionReference(address)
          if (root) {
            recordSessionLineageAlias(root, tab.entityId)
          }
        })
        .catch(() => undefined)
    }
    return () => {
      cancelled = true
    }
  }, [worktreeId, parentSessionId, parentTab, openChatCount])
  const chatNaming = useStructuredChatTabNaming(parentTab)
  const onJump = useCallback(() => {
    if (!parentSessionId) {
      return
    }
    const state = useAppStore.getState()
    const candidates =
      liveAliasId && liveAliasId !== parentSessionId
        ? [liveAliasId, parentSessionId]
        : [parentSessionId]
    const currentParentTab = findParentChatTab(state.unifiedTabsByWorktree, worktreeId, candidates)
    if (!currentParentTab) {
      return
    }
    const target = structuredAgentSessionTargetForTab(state, currentParentTab)
    if (
      activateAndRevealWorkspace(currentParentTab.worktreeId, {
        executionHostId: currentParentTab.executionHostId
      }) !== false
    ) {
      activateStructuredAgentSessionTab({
        worktreeId: currentParentTab.worktreeId,
        tabId: currentParentTab.id,
        ...(target ? { target } : {}),
        flashPane: true
      })
    }
  }, [worktreeId, parentSessionId, liveAliasId])

  if (!parentSessionId) {
    return undefined
  }
  const title =
    parentTab?.customLabel?.trim() ||
    chatNaming.name?.trim() ||
    parentTab?.label?.trim() ||
    (parentTab ? defaultAgentChatLabel(parentTab.agentSessionAgent) : undefined) ||
    savedParentTitle?.trim() ||
    parentSessionId.slice(0, 8)
  return {
    sessionId: parentSessionId,
    title,
    canJump: parentTab !== undefined,
    onJump
  }
}
