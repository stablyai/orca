import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { useAppStore } from '@/store'
import type { AppState } from '@/store/types'
import { activateAndRevealWorkspace } from '@/lib/workspace/activation/worktree-activation'
import { activateTabAndFocusPane } from '@/lib/workspace/tabs/activate-tab-and-focus-pane'
import { activateTerminalTabOnOwner } from '@/lib/workspace/tabs/terminal-tab-owner-activation'
import { tabHasLivePty } from '../../../../../../../shared/workspace-layout/terminal-surfaces/tab-has-live-pty'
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

// Cache `/clear` canonical root -> live session ID so Dock and TabBar stay linked across `/clear`.
const liveSessionByCanonicalRoot = new Map<string, string>()
const canonicalRootByLiveSession = new Map<string, string>()
const lineageListeners = new Set<() => void>()

export function recordSessionLineageAlias(canonicalRoot: string, liveSessionId: string): void {
  if (
    canonicalRootByLiveSession.get(liveSessionId) === canonicalRoot &&
    liveSessionByCanonicalRoot.get(canonicalRoot) === liveSessionId
  ) {
    return
  }
  canonicalRootByLiveSession.set(liveSessionId, canonicalRoot)
  liveSessionByCanonicalRoot.set(canonicalRoot, liveSessionId)
  for (const listener of lineageListeners) {
    listener()
  }
}

function subscribeLineageAliases(listener: () => void): () => void {
  lineageListeners.add(listener)
  return () => lineageListeners.delete(listener)
}

/** Reactive lookup of the live chat session ID currently running `canonicalRoot`'s `/clear` lineage. */
export function useLiveSessionIdForParentRoot(
  canonicalRoot: string | undefined
): string | undefined {
  return useSyncExternalStore(
    subscribeLineageAliases,
    () => (canonicalRoot ? liveSessionByCanonicalRoot.get(canonicalRoot) : undefined),
    () => undefined
  )
}

const MAX_ROOT_LOOKUP_RETRIES = 4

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
    const cached = canonicalRootByLiveSession.get(sessionId)
    return cached ? { sessionId, root: cached } : null
  })
  const [retry, setRetry] = useState<{ sessionId: string; attempt: number }>({
    sessionId,
    attempt: 0
  })
  const attempt = retry.sessionId === sessionId ? retry.attempt : 0
  useEffect(() => {
    if (!target || !hasAnyBoundTerminal) {
      return
    }
    const cached = canonicalRootByLiveSession.get(sessionId)
    if (cached) {
      setResolved({ sessionId, root: cached })
      return
    }
    let cancelled = false
    let retryTimer: ReturnType<typeof setTimeout> | null = null
    void resolveStructuredSessionOrcaSessionId(target, sessionId)
      .then((address) => {
        if (cancelled) {
          return
        }
        const root = parseOrcaSessionReference(address)
        if (root) {
          recordSessionLineageAlias(root, sessionId)
          setResolved({ sessionId, root })
        }
      })
      .catch(() => {
        if (cancelled || attempt >= MAX_ROOT_LOOKUP_RETRIES) {
          return
        }
        retryTimer = setTimeout(
          () => {
            if (!cancelled) {
              setRetry({ sessionId, attempt: attempt + 1 })
            }
          },
          1_500 * 2 ** attempt
        )
      })
    return () => {
      cancelled = true
      if (retryTimer !== null) {
        clearTimeout(retryTimer)
      }
    }
  }, [sessionId, target, hasAnyBoundTerminal, workspaceSessionReady, attempt])
  return resolved?.sessionId === sessionId
    ? resolved.root
    : (canonicalRootByLiveSession.get(sessionId) ?? null)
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
  const leafId =
    target.leafId ??
    layout?.activeLeafId ??
    (layout?.root?.type === 'leaf' ? layout.root.leafId : null)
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
  state.closeTab(tabId)
}
