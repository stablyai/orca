import '@/lib/workspace/ownership/worktree-runtime-owner-index'
import { findIndexedRepoOwnerForHost } from '@/lib/workspace/ownership/repo-owner-index'
import { getRemoteRuntimePtyEnvironmentId } from '@/runtime/hosted-terminals/identity/remote-runtime-pty-owner'
import type { AgentStatusEntry } from '../../../../../shared/agent-status/contracts/agent-status-types'
import {
  getConnectionExecutionHostId,
  toRuntimeExecutionHostId,
  toSshExecutionHostId,
  type ExecutionHostId
} from '../../../../../shared/execution-host/execution-host'
import type { Repo } from '../../../../../shared/repository/repo-types'
import { parseAppSshPtyId } from '../../../../../shared/remote-runtime/ssh/ssh-pty-id'
import type { Tab } from '../../../../../shared/workspace-layout/tab-groups/tab-types'
import type { TerminalTab } from '../../../../../shared/workspace-layout/terminal-tab-types'
import {
  projectedStructuredChatTabSavedName,
  type StructuredChatTabNames
} from '@/runtime/native-chat/naming/structured-chat-tab-name'
import type { Worktree } from '../../../../../shared/worktree/types'
import { tabFromWorktreeAttributedStatusEntry } from '../../sidebar/workspace-card/activity/worktree-agent-row-fallback-tab'
import { agentEntrySessionStartedAt as effectiveWorktreeAgentRowStartedAt } from '../../../../../shared/agent-session/lifecycle/resume/agent-session-start-time'
import type { BuildActivityEventsArgs } from './activity-event-builder'
import { standaloneActivityWorktree } from './activity-standalone-worktree'
import type { Translate } from '@/i18n/use-translate'

export type ActivityTabContext = { worktreeId: string; tab: TerminalTab }
export type ActivityEventOwner = {
  worktree: Worktree
  repo: Repo | null
  missingWorktree?: boolean
}
export type ActivityTabHostIndex = Map<string, Map<string, ExecutionHostId | null>>

// Key derived tab context by original native tab and saved name so unchanged pane builds retain identity.
const agentSessionTerminalTabs = new WeakMap<Tab, { name: string | null; tab: TerminalTab }>()
const attributedTabContexts = new WeakMap<AgentStatusEntry, ActivityTabContext | null>()

export function terminalTabFromAgentSessionTab(
  tab: Tab,
  names: StructuredChatTabNames
): TerminalTab {
  // The chat's name lives on its host, so a rename changes it without changing the tab.
  const name = projectedStructuredChatTabSavedName(tab, names)
  const cached = agentSessionTerminalTabs.get(tab)
  if (cached && cached.name === name) {
    return cached.tab
  }
  const derived: TerminalTab = {
    id: tab.id,
    ptyId: null,
    worktreeId: tab.worktreeId,
    title: name ?? tab.generatedLabel ?? tab.label,
    customTitle: name,
    color: tab.color,
    isPinned: tab.isPinned,
    sortOrder: tab.sortOrder,
    createdAt: tab.createdAt
  }
  agentSessionTerminalTabs.set(tab, { name, tab: derived })
  return derived
}

export function buildActivityTabContext(
  tabsByWorktree: Record<string, TerminalTab[]>,
  unifiedTabsByWorktree: Record<string, Tab[]> | undefined,
  names: StructuredChatTabNames,
  duplicates: Set<string>
): Map<string, ActivityTabContext> {
  const contexts = new Map<string, ActivityTabContext>()
  for (const [worktreeId, tabs] of Object.entries(tabsByWorktree)) {
    for (const tab of tabs) {
      if (contexts.has(tab.id)) {
        duplicates.add(tab.id)
      }
      contexts.set(tab.id, { worktreeId, tab })
    }
  }
  for (const [worktreeId, tabs] of Object.entries(unifiedTabsByWorktree ?? {})) {
    for (const tab of tabs) {
      if (tab.contentType !== 'agent-session') {
        continue
      }
      if (contexts.has(tab.id)) {
        duplicates.add(tab.id)
        continue
      }
      contexts.set(tab.id, { worktreeId, tab: terminalTabFromAgentSessionTab(tab, names) })
    }
  }
  return contexts
}

export function attributedActivityTabContext(entry: AgentStatusEntry): ActivityTabContext | null {
  const cached = attributedTabContexts.get(entry)
  if (cached !== undefined) {
    return cached
  }
  const tab = tabFromWorktreeAttributedStatusEntry(entry, effectiveWorktreeAgentRowStartedAt(entry))
  const context = tab ? { worktreeId: tab.worktreeId, tab } : null
  attributedTabContexts.set(entry, context)
  return context
}

export function activityHostTabId(tab: Tab): string | undefined {
  return tab.contentType === 'terminal'
    ? tab.entityId
    : tab.contentType === 'agent-session'
      ? tab.id
      : undefined
}

function activityTabHostsOf(
  tabs: readonly Tab[],
  duplicates?: Set<string>
): Map<string, ExecutionHostId | null> | null {
  let byTabId: Map<string, ExecutionHostId | null> | null = null
  for (const tab of tabs) {
    const contextTabId = activityHostTabId(tab)
    if (contextTabId === undefined || !tab.executionHostId) {
      continue
    }
    byTabId ??= new Map()
    const existing = byTabId.get(contextTabId)
    if (existing !== undefined) {
      duplicates?.add(contextTabId)
    }
    byTabId.set(
      contextTabId,
      existing === undefined || existing === tab.executionHostId ? tab.executionHostId : null
    )
  }
  return byTabId
}

export function buildActivityTabHostIndex(
  unifiedTabsByWorktree?: Record<string, Tab[]>,
  duplicates?: Set<string>
): ActivityTabHostIndex {
  const index: ActivityTabHostIndex = new Map()
  for (const [worktreeId, tabs] of Object.entries(unifiedTabsByWorktree ?? {})) {
    const byTabId = activityTabHostsOf(tabs, duplicates)
    if (byTabId) {
      index.set(worktreeId, byTabId)
    }
  }
  return index
}

export function resolveActivityExecutionHostId(
  context: ActivityTabContext,
  entry: AgentStatusEntry,
  terminalPtyId: string | null | undefined,
  tabHostIndex: ActivityTabHostIndex
): ExecutionHostId | undefined {
  const tabHostId = tabHostIndex.get(context.worktreeId)?.get(context.tab.id)
  if (tabHostId) {
    return tabHostId
  }
  // Resolve runtime PTY ownership before null connectionId can be mistaken for local.
  const runtimeEnvironmentId = getRemoteRuntimePtyEnvironmentId(terminalPtyId ?? '')
  if (runtimeEnvironmentId) {
    return toRuntimeExecutionHostId(runtimeEnvironmentId)
  }
  if (entry.connectionId !== undefined) {
    return getConnectionExecutionHostId(entry.connectionId)
  }
  const connectionId = parseAppSshPtyId(terminalPtyId ?? '')?.connectionId
  return connectionId ? toSshExecutionHostId(connectionId) : undefined
}

export function resolveActivityEventOwner(
  args: BuildActivityEventsArgs,
  context: ActivityTabContext,
  entry: AgentStatusEntry,
  terminalPtyId: string | null | undefined,
  tabHostIndex: ActivityTabHostIndex,
  ownerCache: Map<string, ActivityEventOwner>,
  t?: Translate
): ActivityEventOwner {
  const executionHostId = resolveActivityExecutionHostId(
    context,
    entry,
    terminalPtyId,
    tabHostIndex
  )
  // Memoize across builds by workspace/host while owner inputs hold; misses otherwise rescan detected worktrees.
  const ownerCacheKey = `${context.worktreeId}\0${executionHostId ?? ''}`
  const cached = ownerCache.get(ownerCacheKey)
  if (cached) {
    return cached
  }
  const resolvedWorktree = args.resolveWorktree?.(context.worktreeId, executionHostId)
  const mappedWorktree = args.worktreeMap.get(context.worktreeId)
  const worktree =
    resolvedWorktree ??
    mappedWorktree ??
    standaloneActivityWorktree(context.worktreeId, executionHostId, t)
  let repo =
    executionHostId && args.repos
      ? findIndexedRepoOwnerForHost(args.repos, worktree.repoId, executionHostId)
      : null
  if (!repo && worktree.runtimeOwnerEnvironmentId && args.repos) {
    repo = findIndexedRepoOwnerForHost(
      args.repos,
      worktree.repoId,
      toRuntimeExecutionHostId(worktree.runtimeOwnerEnvironmentId)
    )
  }
  const owner: ActivityEventOwner = {
    worktree,
    repo: repo ?? args.repoMap.get(worktree.repoId) ?? null,
    missingWorktree:
      !resolvedWorktree &&
      executionHostId !== undefined &&
      args.confirmsWorktreeAbsence?.(context.worktreeId, executionHostId)
  }
  ownerCache.set(ownerCacheKey, owner)
  return owner
}
