import { useCallback } from 'react'
import { useAppStore } from '@/store/index'
import { subscribeAppStoreKeys } from '@/store/use-app-store-keys'
import {
  useAppStateView,
  useAppViewExternalStore,
  type AppStateView
} from '@/store/retained-views/app-state-view'
import type { AppState } from '@/store/types'
import {
  readRecordChanges,
  readTabMapChanges
} from '@/store/record-transitions/keyed-record-change-reads'
import { getTerminalTabOwnerWorktreeIds } from '@/store/terminals/ownership/terminal-tab-owner-index'
import {
  SEAM_TAB_MAP_FIELDS,
  SEAM_SCOPED_TAB_RECORD_FIELDS
} from '@/store/workspace-layout/seam-record-fields'
import { getAgentStatusEpochNow } from '@/lib/agent-status/evidence/agent-status-epoch-clock'
import {
  getWorktreeIdsWithLiveAgent,
  isInactiveWorkspace,
  sameWorktreeIdSet
} from '@/lib/workspace/activity/worktree-activity-state'
import { getWorktreeIdsWithStructuredChat } from '@/lib/workspace/sidebar-visibility/visible-worktree-activity-inputs'
import type { AgentStatusEntry } from '#shared/agent-status/contracts/agent-status-types'
import type { Tab } from '#shared/workspace-layout/tab-groups/tab-types'
import {
  hasUnknownStructuredChat,
  type StructuredChatSleptAtByPaneKey
} from '@/store/slices/agent-status/structured-sessions/structured-chat-slept-at'

type TabLike = { id: string }
type Listener = () => void

// Partial store mocks may omit slices; shared predicates treat absence as empty.
type SleepStateInput = {
  agentStatusByPaneKey?: ReadonlyMap<string, AgentStatusEntry> | null
  agentStatusEpoch?: number
  tabsByWorktree?: Record<string, readonly TabLike[]> | null
  ptyIdsByTabId?: Record<string, string[]> | null
  browserTabsByWorktree?: Record<string, readonly TabLike[]> | null
  unifiedTabsByWorktree?: Record<string, Tab[]> | null
  structuredChatSleptAtByPaneKey?: StructuredChatSleptAtByPaneKey
}

type LiveAgentGeneration = {
  agentStatusByPaneKey: SleepStateInput['agentStatusByPaneKey']
  tabsByWorktree: SleepStateInput['tabsByWorktree']
  agentStatusNow: number
  worktreeIds: ReadonlySet<string>
}

let liveAgentGeneration: LiveAgentGeneration | null = null

// Cache the whole-store live-agent scan across cards by relevant snapshots and freshness epoch.
export function selectWorktreeIdsWithLiveAgent(state: SleepStateInput): ReadonlySet<string> {
  const agentStatusNow = getAgentStatusEpochNow(state.agentStatusEpoch ?? 0)
  if (
    liveAgentGeneration &&
    liveAgentGeneration.agentStatusByPaneKey === state.agentStatusByPaneKey &&
    liveAgentGeneration.tabsByWorktree === state.tabsByWorktree &&
    liveAgentGeneration.agentStatusNow === agentStatusNow
  ) {
    return liveAgentGeneration.worktreeIds
  }
  const worktreeIds = getWorktreeIdsWithLiveAgent(
    state.agentStatusByPaneKey,
    state.tabsByWorktree,
    agentStatusNow
  )
  liveAgentGeneration = {
    agentStatusByPaneKey: state.agentStatusByPaneKey,
    tabsByWorktree: state.tabsByWorktree,
    agentStatusNow,
    worktreeIds
  }
  return worktreeIds
}

/** Use the hide-sleeping predicate; done status alone cannot establish whether a workspace is asleep. */
export function selectIsSleepingWorktree(state: SleepStateInput, worktreeId: string): boolean {
  if (
    hasUnknownStructuredChat(
      state.unifiedTabsByWorktree?.[worktreeId],
      state.structuredChatSleptAtByPaneKey
    )
  ) {
    return false
  }
  return isInactiveWorkspace(
    worktreeId,
    state.tabsByWorktree,
    state.ptyIdsByTabId,
    state.browserTabsByWorktree,
    selectWorktreeIdsWithLiveAgent(state),
    getWorktreeIdsWithStructuredChat(
      state.unifiedTabsByWorktree,
      state.structuredChatSleptAtByPaneKey
    )
  )
}

const SEAM_BROWSER_TAB_FIELDS = ['browserTabsByWorktree'] as const
export const WORKTREE_SLEEP_FIELDS = [
  'agentStatusByPaneKey',
  'agentStatusEpoch',
  ...SEAM_TAB_MAP_FIELDS,
  SEAM_SCOPED_TAB_RECORD_FIELDS[0],
  ...SEAM_BROWSER_TAB_FIELDS,
  'structuredChatSleptAtByPaneKey'
] as const satisfies readonly (keyof SleepStateInput)[]

export function collectTabMapWorktrees(
  before: AppState['tabsByWorktree'] | AppState['unifiedTabsByWorktree'] | null | undefined,
  after: AppState['tabsByWorktree'] | AppState['unifiedTabsByWorktree'] | null | undefined,
  affected: Set<string>
): boolean {
  if (before === after) {
    return true
  }
  if (!before || !after) {
    return false
  }
  const changes = readTabMapChanges(after, before)
  if (!changes) {
    return true
  }
  if (changes.kind !== 'addressed') {
    return false
  }
  for (const worktreeId of changes.workspaceIds) {
    affected.add(worktreeId)
  }
  return true
}

export function collectTabKeyedWorktrees(
  before: Readonly<Record<string, unknown>> | null | undefined,
  after: Readonly<Record<string, unknown>> | null | undefined,
  tabsByWorktree: AppState['tabsByWorktree'] | null | undefined,
  extractTabId: (key: string) => string | null,
  affected: Set<string>
): boolean {
  if (before === after) {
    return true
  }
  if (!before || !after || !tabsByWorktree) {
    return false
  }
  const changes = readRecordChanges(after, before)
  if (!changes) {
    return true
  }
  if (changes.kind !== 'addressed') {
    return false
  }
  for (const key of changes.keys) {
    const tabId = extractTabId(key)
    if (!tabId) {
      return false
    }
    let found = false
    // Query only the next tab map so the shared tab-owner singleton never rewinds backward.
    for (const worktreeId of getTerminalTabOwnerWorktreeIds(tabsByWorktree, tabId)) {
      affected.add(worktreeId)
      found = true
    }
    if (!found) {
      return false
    }
  }
  return true
}

const identityTabId = (key: string): string => key
const sleepListenersByWorktree = new Map<string, Set<Listener>>()
let stopSleepSubscription: (() => void) | undefined
let prevSleepState: AppState | null = null
let prevSleepLive: ReadonlySet<string> | null = null

function notifySleepBucket(bucket: Set<Listener> | undefined): void {
  if (!bucket) {
    return
  }
  for (const entry of Array.from(bucket)) {
    if (!bucket.has(entry)) {
      continue
    }
    try {
      entry()
    } catch (error) {
      console.error('Worktree sleep observer failed', error)
    }
  }
}

function computeSleepAffected(
  prevState: AppState,
  nextState: AppState,
  prevLive: ReadonlySet<string>,
  nextLive: ReadonlySet<string>
): Set<string> | null {
  if (
    nextState.browserTabsByWorktree !== prevState.browserTabsByWorktree ||
    nextState.structuredChatSleptAtByPaneKey !== prevState.structuredChatSleptAtByPaneKey
  ) {
    return null
  }
  const affected = new Set<string>()
  if (nextLive !== prevLive && !sameWorktreeIdSet(prevLive, nextLive)) {
    for (const id of prevLive) {
      if (!nextLive.has(id)) {
        affected.add(id)
      }
    }
    for (const id of nextLive) {
      if (!prevLive.has(id)) {
        affected.add(id)
      }
    }
  }
  if (
    !collectTabMapWorktrees(prevState.tabsByWorktree, nextState.tabsByWorktree, affected) ||
    !collectTabMapWorktrees(
      prevState.unifiedTabsByWorktree,
      nextState.unifiedTabsByWorktree,
      affected
    ) ||
    !collectTabKeyedWorktrees(
      prevState.ptyIdsByTabId,
      nextState.ptyIdsByTabId,
      nextState.tabsByWorktree,
      identityTabId,
      affected
    )
  ) {
    return null
  }
  return affected
}

function onSleepStoreUpdate(): void {
  const nextState = useAppStore.getState()
  const nextLive = selectWorktreeIdsWithLiveAgent(nextState)
  const affected =
    prevSleepState && prevSleepLive
      ? computeSleepAffected(prevSleepState, nextState, prevSleepLive, nextLive)
      : null
  prevSleepState = nextState
  prevSleepLive = nextLive
  if (affected === null) {
    for (const bucket of Array.from(sleepListenersByWorktree.values())) {
      notifySleepBucket(bucket)
    }
    return
  }
  for (const worktreeId of affected) {
    notifySleepBucket(sleepListenersByWorktree.get(worktreeId))
  }
}

const initialViewState = (view: AppStateView): AppState =>
  typeof view.getInitialState === 'function' ? view.getInitialState() : view.getState()

export function subscribeWorktreeSleepFor(worktreeId: string, listener: Listener): () => void {
  const entry = (): void => listener()
  let bucket = sleepListenersByWorktree.get(worktreeId)
  if (!bucket) {
    bucket = new Set()
    sleepListenersByWorktree.set(worktreeId, bucket)
  }
  bucket.add(entry)
  if (!stopSleepSubscription) {
    prevSleepState = useAppStore.getState()
    prevSleepLive = selectWorktreeIdsWithLiveAgent(prevSleepState)
    stopSleepSubscription = subscribeAppStoreKeys(WORKTREE_SLEEP_FIELDS, onSleepStoreUpdate)
  }
  return () => {
    if (!bucket.delete(entry)) {
      return
    }
    if (bucket.size === 0) {
      sleepListenersByWorktree.delete(worktreeId)
    }
    if (sleepListenersByWorktree.size === 0) {
      stopSleepSubscription?.()
      stopSleepSubscription = undefined
      prevSleepState = null
      prevSleepLive = null
    }
  }
}

export function useIsSleepingWorktree(worktreeId: string): boolean {
  const view = useAppStateView()
  const subscribe = useCallback(
    (listener: () => void) => subscribeWorktreeSleepFor(worktreeId, listener),
    [worktreeId]
  )
  const getSnapshot = useCallback(
    () => selectIsSleepingWorktree(view.getState(), worktreeId),
    [view, worktreeId]
  )
  const getInitial = useCallback(
    () => selectIsSleepingWorktree(initialViewState(view), worktreeId),
    [view, worktreeId]
  )
  return useAppViewExternalStore(subscribe, getSnapshot, getInitial)
}
