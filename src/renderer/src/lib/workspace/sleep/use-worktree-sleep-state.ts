import { useCallback } from 'react'
import { useAppStore } from '@/store/index'
import { subscribeAppStoreKeys } from '@/store/use-app-store-keys'
import { useAppStateView, useAppViewExternalStore } from '@/store/retained-views/app-state-view'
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
  isInactiveWorkspace
} from '@/lib/workspace/activity/worktree-activity-state'
import { getWorktreeIdsWithStructuredChat } from '@/lib/workspace/sidebar-visibility/visible-worktree-activity-inputs'
import type { AgentStatusEntry } from '#shared/agent-status/contracts/agent-status-types'
import { setsEqual } from '#shared/collections/sets-equal'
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
  before: AppState['tabsByWorktree'] | AppState['unifiedTabsByWorktree'],
  after: AppState['tabsByWorktree'] | AppState['unifiedTabsByWorktree'],
  affected: Set<string>
): boolean {
  if (before === after) {
    return true
  }
  const changes = readTabMapChanges(after, before)
  if (changes?.kind !== 'addressed') {
    return false
  }
  for (const worktreeId of changes.workspaceIds) {
    affected.add(worktreeId)
  }
  return true
}

export function collectTabKeyedWorktrees(
  before: Readonly<Record<string, unknown>>,
  after: Readonly<Record<string, unknown>>,
  tabsByWorktree: AppState['tabsByWorktree'],
  affected: Set<string>,
  extractTabId?: (key: string) => string | null
): boolean {
  if (before === after) {
    return true
  }
  const changes = readRecordChanges(after, before)
  if (changes?.kind !== 'addressed') {
    return false
  }
  for (const key of changes.keys) {
    const tabId = extractTabId ? extractTabId(key) : key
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

export function createWorktreeListenerHub(
  errorLabel: string,
  connect: (notify: (affected: ReadonlySet<string> | null) => void) => () => void
): (worktreeId: string, listener: Listener) => () => void {
  const buckets = new Map<string, Set<Listener>>()
  let disconnect: (() => void) | undefined

  function notifyBucket(bucket: Set<Listener> | undefined): void {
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
        console.error(errorLabel, error)
      }
    }
  }

  function notify(affected: ReadonlySet<string> | null): void {
    if (affected === null) {
      for (const bucket of Array.from(buckets.values())) {
        notifyBucket(bucket)
      }
      return
    }
    for (const worktreeId of affected) {
      notifyBucket(buckets.get(worktreeId))
    }
  }

  return (worktreeId, listener) => {
    const entry = (): void => listener()
    let bucket = buckets.get(worktreeId)
    if (!bucket) {
      bucket = new Set()
      buckets.set(worktreeId, bucket)
    }
    bucket.add(entry)
    disconnect ??= connect(notify)
    return () => {
      if (!bucket.delete(entry)) {
        return
      }
      if (bucket.size === 0) {
        buckets.delete(worktreeId)
      }
      if (buckets.size === 0) {
        disconnect?.()
        disconnect = undefined
      }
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
  if (nextLive !== prevLive && !setsEqual(prevLive, nextLive)) {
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
  for (const key of SEAM_TAB_MAP_FIELDS) {
    if (!collectTabMapWorktrees(prevState[key], nextState[key], affected)) {
      return null
    }
  }
  return collectTabKeyedWorktrees(
    prevState.ptyIdsByTabId,
    nextState.ptyIdsByTabId,
    nextState.tabsByWorktree,
    affected
  )
    ? affected
    : null
}

export const subscribeWorktreeSleepFor = createWorktreeListenerHub(
  'Worktree sleep observer failed',
  (notify) => {
    let prevState = useAppStore.getState()
    let prevLive = selectWorktreeIdsWithLiveAgent(prevState)
    return subscribeAppStoreKeys(WORKTREE_SLEEP_FIELDS, () => {
      const nextState = useAppStore.getState()
      const nextLive = selectWorktreeIdsWithLiveAgent(nextState)
      const affected = computeSleepAffected(prevState, nextState, prevLive, nextLive)
      prevState = nextState
      prevLive = nextLive
      notify(affected)
    })
  }
)

export function useIsSleepingWorktree(worktreeId: string): boolean {
  const view = useAppStateView()
  const subscribe = useCallback(
    (listener: () => void) => subscribeWorktreeSleepFor(worktreeId, listener),
    [worktreeId]
  )
  return useAppViewExternalStore(subscribe, () =>
    selectIsSleepingWorktree(view.getState(), worktreeId)
  )
}
