import { useEffect, useRef, useState } from 'react'
import { useAppStore } from '@/store'
import type { AppState } from '@/store/types'
import { activateAndRevealWorkspace } from '@/lib/workspace/activation/worktree-activation'
import { activateTabAndFocusPane } from '@/lib/workspace/tabs/activate-tab-and-focus-pane'
import { activateTerminalTabOnOwner } from '@/lib/workspace/tabs/terminal-tab-owner-activation'
import { tabHasLivePty } from '../../../../../../../shared/workspace-layout/terminal-surfaces/tab-has-live-pty'
import { collectLeafIds } from '../../../../../../../shared/workspace-layout/terminal-topology/terminal-pane-layout-tree'
import { resolveTerminalTabTitle } from '../../../../../../../shared/workspace-layout/tab-groups/tab-title-resolution'
import type { TerminalTab } from '../../../../../../../shared/workspace-layout/terminal-tab-types'
import type { RuntimeClientTarget } from '../../../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { parseOrcaSessionReference } from '../../../../../../../shared/agent-session/identity/orca-session-address'
import {
  parseExecutionHostId,
  type ExecutionHostId
} from '../../../../../../../shared/execution-host/execution-host'
import { ownWorkspaceValues } from '@/lib/workspace/ownership/own-workspace-entries'
import { resolveStructuredSessionOrcaSessionId } from '@/runtime/native-chat/orchestration/structured-session-orca-session-id'
import { closeTerminalTab } from '@/components/terminal/tab-lifecycle/terminal-tab-actions'
import {
  getCachedCanonicalSessionRoot,
  recordSessionLineageAlias,
  startLineageLookupLoop,
  useLiveSessionIdForParentRoot
} from './session-lineage-lookup'

export { recordSessionLineageAlias, useLiveSessionIdForParentRoot }

export type SessionBoundTerminalTarget = {
  tabId: string
  worktreeId: string
  leafId: string | null
  executionHostId?: ExecutionHostId
}

export type SessionBoundTerminal = SessionBoundTerminalTarget & {
  title: string
  running: boolean
  isPinned: boolean
  createdAt: number
}

const EMPTY_BOUND_TERMINALS: readonly SessionBoundTerminal[] = []

function useCanonicalSessionRoot(
  sessionId: string,
  target: RuntimeClientTarget | undefined
): string | null {
  const workspaceSessionReady = useAppStore((state) => state.workspaceSessionReady)
  const hasAnyBoundTerminal = useAppStore((state) => {
    for (const tabs of ownWorkspaceValues(state.tabsByWorktree)) {
      for (const tab of tabs) {
        if (tab.parentSessionId) {
          return true
        }
      }
    }
    return false
  })
  const [resolved, setResolved] = useState<{ sessionId: string; root: string } | null>(() => {
    const cached = getCachedCanonicalSessionRoot(sessionId)
    return cached ? { sessionId, root: cached } : null
  })
  const targetKind = target?.kind
  const targetEnvironmentId = target?.kind === 'environment' ? target.environmentId : null
  useEffect(() => {
    if (!targetKind || !hasAnyBoundTerminal) {
      return
    }
    const rpcTarget: RuntimeClientTarget =
      targetKind === 'environment' && targetEnvironmentId
        ? { kind: 'environment', environmentId: targetEnvironmentId }
        : { kind: 'local' }
    const cached = getCachedCanonicalSessionRoot(sessionId)
    if (cached) {
      setResolved({ sessionId, root: cached })
      return
    }
    return startLineageLookupLoop({
      environmentIds: targetEnvironmentId ? [targetEnvironmentId] : undefined,
      run: async (isCancelled) => {
        const existing = getCachedCanonicalSessionRoot(sessionId)
        if (existing) {
          if (!isCancelled()) {
            setResolved({ sessionId, root: existing })
          }
          return 'done'
        }
        const address = await resolveStructuredSessionOrcaSessionId(rpcTarget, sessionId)
        if (isCancelled()) {
          return 'done'
        }
        const root = parseOrcaSessionReference(address)
        if (root) {
          recordSessionLineageAlias(root, sessionId)
          setResolved({ sessionId, root })
        }
        return 'done'
      }
    })
  }, [sessionId, targetKind, targetEnvironmentId, hasAnyBoundTerminal, workspaceSessionReady])
  return resolved?.sessionId === sessionId
    ? resolved.root
    : (getCachedCanonicalSessionRoot(sessionId) ?? null)
}

function matchesSessionOrRoot(
  parentSessionId: string | undefined,
  sessionId: string,
  canonicalRoot: string | null
): boolean {
  if (!parentSessionId) {
    return false
  }
  return (
    parentSessionId === sessionId || (canonicalRoot !== null && parentSessionId === canonicalRoot)
  )
}

function matchingBoundTabs(
  tabsByWorktree: Record<string, TerminalTab[]>,
  sessionId: string,
  canonicalRoot: string | null
): TerminalTab[] {
  const matched: TerminalTab[] = []
  for (const tabs of ownWorkspaceValues(tabsByWorktree)) {
    for (const tab of tabs) {
      if (matchesSessionOrRoot(tab.parentSessionId, sessionId, canonicalRoot)) {
        matched.push(tab)
      }
    }
  }
  return matched
}

function sameBoundTerminals(
  previous: readonly SessionBoundTerminal[],
  next: readonly SessionBoundTerminal[]
): boolean {
  if (previous.length !== next.length) {
    return false
  }
  for (let index = 0; index < previous.length; index++) {
    const left = previous[index]!
    const right = next[index]!
    if (
      left.tabId !== right.tabId ||
      left.worktreeId !== right.worktreeId ||
      left.leafId !== right.leafId ||
      left.executionHostId !== right.executionHostId ||
      left.title !== right.title ||
      left.running !== right.running ||
      left.isPinned !== right.isPinned ||
      left.createdAt !== right.createdAt
    ) {
      return false
    }
  }
  return true
}

function selectSessionBoundTerminals(
  state: AppState,
  sessionId: string,
  canonicalRoot: string | null
): readonly SessionBoundTerminal[] {
  const tabs = matchingBoundTabs(state.tabsByWorktree, sessionId, canonicalRoot)
  if (tabs.length === 0) {
    return EMPTY_BOUND_TERMINALS
  }
  const generatedTitlesEnabled = state.settings?.tabAutoGenerateTitle === true
  return tabs
    .slice()
    .sort((a, b) => a.createdAt - b.createdAt || a.id.localeCompare(b.id))
    .map((tab): SessionBoundTerminal => {
      const layout = state.terminalLayoutsByTabId[tab.id]
      const leafId =
        layout?.activeLeafId ?? (layout?.root?.type === 'leaf' ? layout.root.leafId : null)
      const title = resolveTerminalTabTitle(tab, generatedTitlesEnabled, tab.title)
      const running = tabHasLivePty(state.ptyIdsByTabId, tab.id)
      const unified = state.unifiedTabsByWorktree[tab.worktreeId]?.find(
        (candidate) => candidate.contentType === 'terminal' && candidate.entityId === tab.id
      )
      return {
        tabId: tab.id,
        worktreeId: tab.worktreeId,
        leafId,
        ...(unified?.executionHostId ? { executionHostId: unified.executionHostId } : {}),
        title,
        running,
        isPinned: tab.isPinned === true,
        createdAt: tab.createdAt
      }
    })
}

export function useHasSessionBoundTerminals(
  sessionId: string,
  target?: RuntimeClientTarget
): boolean {
  const canonicalRoot = useCanonicalSessionRoot(sessionId, target)
  return useAppStore((state) => {
    for (const tabs of ownWorkspaceValues(state.tabsByWorktree)) {
      for (const tab of tabs) {
        if (matchesSessionOrRoot(tab.parentSessionId, sessionId, canonicalRoot)) {
          return true
        }
      }
    }
    return false
  })
}

export function useSessionBoundTerminals(
  sessionId: string,
  target?: RuntimeClientTarget
): readonly SessionBoundTerminal[] {
  const canonicalRoot = useCanonicalSessionRoot(sessionId, target)
  const cacheKey = canonicalRoot ? `${sessionId}\0${canonicalRoot}` : sessionId
  const cacheRef = useRef<{
    cacheKey: string
    value: readonly SessionBoundTerminal[]
  }>({ cacheKey, value: EMPTY_BOUND_TERMINALS })

  return useAppStore((state) => {
    const next = selectSessionBoundTerminals(state, sessionId, canonicalRoot)
    const cached = cacheRef.current
    if (cached.cacheKey === cacheKey && sameBoundTerminals(cached.value, next)) {
      return cached.value
    }
    cacheRef.current = { cacheKey, value: next }
    return next
  })
}

export function openSessionBoundTerminal(target: SessionBoundTerminalTarget): void {
  if (
    activateAndRevealWorkspace(
      target.worktreeId,
      target.executionHostId ? { executionHostId: target.executionHostId } : undefined
    ) === false
  ) {
    return
  }
  const state = useAppStore.getState()
  const layout = state.terminalLayoutsByTabId[target.tabId]
  const liveLeafIds = collectLeafIds(layout?.root)
  const leafId =
    (target.leafId && liveLeafIds.includes(target.leafId) ? target.leafId : null) ??
    (layout?.activeLeafId && liveLeafIds.includes(layout.activeLeafId)
      ? layout.activeLeafId
      : null) ??
    liveLeafIds[0] ??
    layout?.activeLeafId ??
    target.leafId ??
    null
  const parsedHost = target.executionHostId ? parseExecutionHostId(target.executionHostId) : null
  const ownerEnvironmentId = parsedHost?.kind === 'runtime' ? parsedHost.environmentId : undefined
  if (leafId) {
    activateTabAndFocusPane(target.tabId, leafId, {
      flashFocusedPane: true,
      scrollToBottomIfOutputSinceLastView: true
    })
    activateTerminalTabOnOwner(target.worktreeId, target.tabId, leafId, ownerEnvironmentId)
    return
  }
  state.setActiveTab(target.tabId)
  state.setActiveTabType('terminal', target.worktreeId)
}

export function closeSessionBoundTerminal(tabId: string): void {
  const state = useAppStore.getState()
  for (const tabs of ownWorkspaceValues(state.tabsByWorktree)) {
    const tab = tabs.find((candidate) => candidate.id === tabId)
    if (tab?.isPinned) {
      return
    }
  }
  closeTerminalTab(tabId, { reason: 'user', rejectPinned: true })
}
