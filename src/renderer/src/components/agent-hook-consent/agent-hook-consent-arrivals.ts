import { useAppStore } from '@/store/index'
import type { AppState } from '@/store/types'
import { readRecordChanges } from '@/store/record-transitions/keyed-record-change-reads'
import {
  getTerminalTab,
  getTerminalTabOwnerWorktreeId
} from '@/store/terminals/ownership/terminal-tab-owner-index'
import { getKnownExecutionHostIdForWorktree } from '@/lib/workspace/ownership/worktree-runtime-owner'
import { workspaceOwnerKeys } from '@/lib/workspace/ownership/worktree-runtime-owner-state'
import { selectFolderWorkspaceOnHost } from '@/store/folder-workspaces/folder-workspace-record-index'
import { getConnectionIdFromState } from '@/lib/workspace/ownership/connection-owner-resolution'
import { getFolderWorkspaceStatusConnectionId } from '@/lib/workspace/ownership/folder-workspace-connection'
import {
  isLocalNativeWindowsConpty,
  isLocalPtyOwner,
  resolveWindowsShellOverride
} from '@/lib/pane-manager/terminal-protocol/windows-pty-compatibility'
import { findWorktreeById } from '@/store/github/refresh/worktree-refresh'
import { getIndexedRepoMap } from '@/store/repos/repository-catalog-index'
import {
  LOCAL_EXECUTION_HOST_ID,
  UNRESOLVED_OWNER_HOST_ID
} from '../../../../shared/execution-host/execution-host'
import { parseWorkspaceKey } from '../../../../shared/workspace/identity/workspace-scope'
import { getRepoIdFromWorktreeId } from '../../../../shared/worktree/id'
import {
  isAgentHookConsentTarget,
  type AgentHookConsentTarget
} from '../../../../shared/agent-hook-listener/configuration/agent-hook-consent'
import type { TerminalTab } from '../../../../shared/workspace-layout/terminal-tab-types'

type PaneLocality = 'local' | 'remote' | 'unresolved'

const consentTarget = (agent: string | null | undefined): AgentHookConsentTarget | null => {
  const target = agent === 'claude-agent-teams' ? 'claude' : agent
  return isAgentHookConsentTarget(target) ? target : null
}

const paneKeyTabId = (paneKey: string): string => {
  const i = paneKey.indexOf(':')
  return i === -1 ? paneKey : paneKey.slice(0, i)
}

function paneAgents(state: AppState, paneKey: string): AgentHookConsentTarget[] {
  const fg = consentTarget(state.paneForegroundAgentByPaneKey[paneKey]?.agent)
  const launch = consentTarget(state.agentLaunchConfigByPaneKey[paneKey]?.identity.agentType)
  return fg && launch && launch !== fg ? [fg, launch] : fg ? [fg] : launch ? [launch] : []
}

function setMapEntry(map: Map<string, Set<string>>, key: string, value: string, add: boolean) {
  let set = map.get(key)
  if (add) {
    if (!set) {
      map.set(key, (set = new Set()))
    }
    set.add(value)
  } else if (set && set.delete(value) && set.size === 0) {
    map.delete(key)
  }
}

// Why: only panes whose owner and connection positively resolve to this machine count; unhydrated tabs wait.
function paneLocality(state: AppState, worktreeId: string, tab: TerminalTab): PaneLocality {
  const executionHostId = getKnownExecutionHostIdForWorktree(state, worktreeId)
  if (executionHostId === null || executionHostId === UNRESOLVED_OWNER_HOST_ID) {
    return 'unresolved'
  }
  if (executionHostId !== LOCAL_EXECUTION_HOST_ID) {
    return 'remote'
  }
  const scope = parseWorkspaceKey(worktreeId)
  const connectionId =
    scope?.type === 'folder'
      ? getFolderWorkspaceStatusConnectionId(state, scope.folderWorkspaceId)
      : getConnectionIdFromState(state, worktreeId)
  if (connectionId === undefined) {
    return 'unresolved'
  }
  if (!isLocalPtyOwner({ executionHostId, connectionId })) {
    return 'remote'
  }
  const userAgent = typeof navigator === 'undefined' ? '' : navigator.userAgent
  if (!userAgent.includes('Windows')) {
    return 'local'
  }
  const cwd =
    scope?.type === 'folder'
      ? selectFolderWorkspaceOnHost(state, scope.folderWorkspaceId, executionHostId)?.folderPath
      : (findWorktreeById(state, worktreeId, executionHostId)?.path ??
        (state.repos
          ? getIndexedRepoMap(state.repos).get(getRepoIdFromWorktreeId(worktreeId))?.path
          : undefined))
  const shellOverride = resolveWindowsShellOverride(
    tab.shellOverride,
    state.settings?.terminalWindowsShell
  )
  return isLocalNativeWindowsConpty({
    userAgent,
    connectionId,
    cwd,
    shellOverride,
    executionHostId
  })
    ? 'local'
    : 'remote'
}

function diffKeys<T>(
  next: Record<string, T>,
  previous: Record<string, T> | undefined,
  trackDeleted: boolean
): { changed: string[]; deleted: Iterable<string> } {
  if (!previous) {
    return { changed: Object.keys(next), deleted: [] }
  }
  const changes = readRecordChanges(next, previous)
  if (changes === null) {
    return { changed: [], deleted: [] }
  }
  const candidates = changes.kind === 'addressed' ? changes.keys : Object.keys(next)
  return {
    changed: [...candidates].filter(
      (k) => Object.hasOwn(next, k) && !Object.is(next[k], previous[k])
    ),
    deleted:
      changes.kind === 'addressed'
        ? changes.deleted
        : trackDeleted
          ? Object.keys(previous).filter((k) => !Object.hasOwn(next, k))
          : []
  }
}

/** Reports each local consent agent once per run while `isWanted` holds for it. Returns the unsubscribe. */
export function watchAgentHookConsentArrivals(
  isWanted: (agent: AgentHookConsentTarget) => boolean,
  onArrive: (agent: AgentHookConsentTarget) => void
): () => void {
  const pendingTab = new Map<string, Set<string>>()
  const pendingOwner = new Map<string, Set<string>>()

  const deliver = (
    state: AppState,
    wt: string,
    tab: TerminalTab,
    agent: AgentHookConsentTarget,
    key: string
  ) => {
    if (!isWanted(agent)) {
      return
    }
    const locality = paneLocality(state, wt, tab)
    if (locality === 'local') {
      onArrive(agent)
    } else if (locality === 'unresolved') {
      setMapEntry(pendingOwner, wt, key, true)
    }
  }

  const checkPane = (
    state: AppState,
    paneKey: string,
    agent: AgentHookConsentTarget,
    owner?: [string, TerminalTab]
  ) => {
    if (!isWanted(agent)) {
      return
    }
    const tabId = paneKeyTabId(paneKey)
    const wt = owner?.[0] ?? getTerminalTabOwnerWorktreeId(state.tabsByWorktree, tabId)
    const tab = owner?.[1] ?? (wt ? getTerminalTab(state.tabsByWorktree, tabId) : undefined)
    if (!wt || !tab) {
      setMapEntry(pendingTab, tabId, paneKey, true)
    } else {
      deliver(state, wt, tab, agent, paneKey)
    }
  }

  const processTabs = (state: AppState, prev?: AppState) => {
    const { changed, deleted } = diffKeys(
      state.tabsByWorktree,
      prev?.tabsByWorktree,
      pendingOwner.size > 0
    )
    for (const wt of deleted) {
      pendingOwner.delete(wt)
    }
    for (const wt of changed) {
      const nextTabs = state.tabsByWorktree[wt] ?? []
      const prevTabs = prev?.tabsByWorktree[wt]
      const prevById = prevTabs?.length ? new Map(prevTabs.map((t) => [t.id, t])) : null
      const liveIds = pendingOwner.has(wt) ? new Set<string>() : null
      for (const tab of nextTabs) {
        liveIds?.add(tab.id)
        const prevTab = prevById?.get(tab.id)
        const agent = consentTarget(tab.launchAgent)
        if (agent && (!prevTab || agent !== consentTarget(prevTab.launchAgent))) {
          deliver(state, wt, tab, agent, tab.id)
        }
        const waiting = pendingTab.get(tab.id)
        if (waiting) {
          pendingTab.delete(tab.id)
          for (const paneKey of waiting) {
            for (const paneAgent of paneAgents(state, paneKey)) {
              checkPane(state, paneKey, paneAgent, [wt, tab])
            }
          }
        }
      }
      if (liveIds) {
        for (const key of pendingOwner.get(wt) ?? []) {
          if (!liveIds.has(paneKeyTabId(key))) {
            setMapEntry(pendingOwner, wt, key, false)
          }
        }
      }
    }
  }

  const processPanes = <T>(
    state: AppState,
    next: Record<string, T>,
    prev: Record<string, T> | undefined,
    agentOf: (entry: T | undefined) => AgentHookConsentTarget | null
  ) => {
    const { changed, deleted } = diffKeys(next, prev, pendingTab.size > 0 || pendingOwner.size > 0)
    const prune = (paneKey: string) => {
      if (paneAgents(state, paneKey).length > 0) {
        return
      }
      const tabId = paneKeyTabId(paneKey)
      setMapEntry(pendingTab, tabId, paneKey, false)
      if (paneKey !== tabId) {
        for (const wt of pendingOwner.keys()) {
          setMapEntry(pendingOwner, wt, paneKey, false)
        }
      }
    }
    for (const paneKey of deleted) {
      prune(paneKey)
    }
    for (const paneKey of changed) {
      const nextAgent = agentOf(next[paneKey])
      if (!nextAgent) {
        prune(paneKey)
      } else if (nextAgent !== (prev ? agentOf(prev[paneKey]) : null)) {
        checkPane(state, paneKey, nextAgent)
      }
    }
  }

  const recheckOwners = (state: AppState) => {
    for (const [wt, keys] of pendingOwner) {
      const tabs = state.tabsByWorktree[wt]
      if (!tabs?.length) {
        pendingOwner.delete(wt)
        continue
      }
      const tabsById = new Map(tabs.map((t) => [t.id, t]))
      for (const key of keys) {
        const tabId = paneKeyTabId(key)
        const tab = tabsById.get(tabId)
        const tabAgent = tab && key === tabId ? consentTarget(tab.launchAgent) : null
        const candidates = tab
          ? [...new Set([...(tabAgent ? [tabAgent] : []), ...paneAgents(state, key)])].filter(
              isWanted
            )
          : []
        if (!tab || candidates.length === 0) {
          setMapEntry(pendingOwner, wt, key, false)
          continue
        }
        const locality = paneLocality(state, wt, tab)
        if (locality !== 'unresolved') {
          setMapEntry(pendingOwner, wt, key, false)
          if (locality === 'local') {
            for (const agent of candidates) {
              if (isWanted(agent)) {
                onArrive(agent)
              }
            }
          }
        }
      }
    }
  }

  const sync = (state: AppState, prev?: AppState) => {
    if (!prev || state.tabsByWorktree !== prev.tabsByWorktree) {
      processTabs(state, prev)
    }
    const fg = state.paneForegroundAgentByPaneKey
    if (!prev || fg !== prev.paneForegroundAgentByPaneKey) {
      processPanes(state, fg, prev?.paneForegroundAgentByPaneKey, (e) => consentTarget(e?.agent))
    }
    const launch = state.agentLaunchConfigByPaneKey
    if (!prev || launch !== prev.agentLaunchConfigByPaneKey) {
      processPanes(state, launch, prev?.agentLaunchConfigByPaneKey, (e) =>
        consentTarget(e?.identity.agentType)
      )
    }
    if (prev && pendingOwner.size > 0 && workspaceOwnerKeys.some((k) => state[k] !== prev[k])) {
      recheckOwners(state)
    }
  }

  sync(useAppStore.getState())
  // Why a filtered subscription: a selector would rescan every tab on each store write.
  return useAppStore.subscribe((state, prev) => sync(state, prev))
}
