import { useAppStore } from '@/store/index'
import { subscribeAppStoreKeys } from '@/store/use-app-store-keys'
import { SEAM_TAB_MAP_FIELDS } from '@/store/workspace-layout/seam-record-fields'
import type { AppState } from '@/store/types'
import type { AgentStatusProjection } from '@/store/slices/agent-status/projection/agent-status-projection'
import { workspaceOwnerKeys } from '@/lib/workspace/ownership/worktree-runtime-owner-state'
import {
  collectTabKeyedWorktrees,
  collectTabMapWorktrees
} from '@/lib/workspace/sleep/use-worktree-sleep-state'
import { parsePaneKey } from '#shared/workspace-layout/stable-pane-id'
import { agentRowFields } from './worktree-agent-host-ownership'
import {
  subscribeArchivedPanes,
  useUnifiedThreads
} from '../../threads/unified/unified-threads-store'

const SEAM_BROWSER_TAB_FIELDS = ['browserTabsByWorktree'] as const
export const worktreeActivityFields = [
  ...agentRowFields,
  SEAM_TAB_MAP_FIELDS[0],
  ...SEAM_BROWSER_TAB_FIELDS,
  'structuredChatSleptAtByPaneKey',
  'paneForegroundAgentByPaneKey',
  'runtimePaneTitlesByTabId',
  'wslHostStatuses'
] as const

type Listener = () => void
type ArchivedPanes = ReturnType<typeof useUnifiedThreads.getState>['archivedPanes']

const identityTabId = (key: string): string => key
const paneKeyToTabId = (key: string): string | null => parsePaneKey(key)?.tabId ?? null

const activityListenersByWorktree = new Map<string, Set<Listener>>()
let stopActivityApp: (() => void) | undefined
let stopActivityArchived: (() => void) | undefined
let prevActivityState: AppState | null = null
let prevArchivedPanes: ArchivedPanes | null = null
let watchedProjection: AgentStatusProjection | null = null
let projectionCursor = 0

function notifyActivityBucket(bucket: Set<Listener> | undefined): void {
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
      console.error('Worktree status observer failed', error)
    }
  }
}

function broadcastActivity(): void {
  for (const bucket of Array.from(activityListenersByWorktree.values())) {
    notifyActivityBucket(bucket)
  }
}

function computeActivityAffected(
  prevState: AppState,
  nextState: AppState,
  nextArchived: ArchivedPanes,
  nextProj: AgentStatusProjection | null
): Set<string> | null {
  if (
    nextArchived !== prevArchivedPanes ||
    nextState.wslHostStatuses !== prevState.wslHostStatuses ||
    nextState.browserTabsByWorktree !== prevState.browserTabsByWorktree ||
    nextState.structuredChatSleptAtByPaneKey !== prevState.structuredChatSleptAtByPaneKey ||
    !nextProj ||
    nextProj !== watchedProjection
  ) {
    return null
  }
  for (const key of workspaceOwnerKeys) {
    if (nextState[key] !== prevState[key]) {
      return null
    }
  }
  const affected = new Set<string>()
  if (nextProj.worktreeChanges.cursor() !== projectionCursor) {
    const delta = nextProj.worktreeChanges.since(projectionCursor)
    if (delta === null) {
      return null
    }
    for (const worktreeId of delta) {
      affected.add(worktreeId)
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
    ) ||
    !collectTabKeyedWorktrees(
      prevState.terminalLayoutsByTabId,
      nextState.terminalLayoutsByTabId,
      nextState.tabsByWorktree,
      identityTabId,
      affected
    ) ||
    !collectTabKeyedWorktrees(
      prevState.runtimePaneTitlesByTabId,
      nextState.runtimePaneTitlesByTabId,
      nextState.tabsByWorktree,
      identityTabId,
      affected
    ) ||
    !collectTabKeyedWorktrees(
      prevState.paneForegroundAgentByPaneKey,
      nextState.paneForegroundAgentByPaneKey,
      nextState.tabsByWorktree,
      paneKeyToTabId,
      affected
    )
  ) {
    return null
  }
  return affected
}

function onActivityStoreUpdate(): void {
  const nextState = useAppStore.getState()
  const nextArchived = useUnifiedThreads.getState().archivedPanes
  const nextProj = nextState.agentStatusByPaneKey?.projection ?? null
  const affected = prevActivityState
    ? computeActivityAffected(prevActivityState, nextState, nextArchived, nextProj)
    : null
  prevActivityState = nextState
  prevArchivedPanes = nextArchived
  watchedProjection = nextProj
  projectionCursor = nextProj ? nextProj.worktreeChanges.cursor() : 0
  if (affected === null) {
    broadcastActivity()
    return
  }
  for (const worktreeId of affected) {
    notifyActivityBucket(activityListenersByWorktree.get(worktreeId))
  }
}

function onArchivedUpdate(): void {
  const nextArchived = useUnifiedThreads.getState().archivedPanes
  if (nextArchived === prevArchivedPanes) {
    return
  }
  prevArchivedPanes = nextArchived
  broadcastActivity()
}

export function subscribeWorktreeActivityFor(worktreeId: string, listener: Listener): () => void {
  const entry = (): void => listener()
  let bucket = activityListenersByWorktree.get(worktreeId)
  if (!bucket) {
    bucket = new Set()
    activityListenersByWorktree.set(worktreeId, bucket)
  }
  bucket.add(entry)
  if (!stopActivityApp) {
    prevActivityState = useAppStore.getState()
    prevArchivedPanes = useUnifiedThreads.getState().archivedPanes
    watchedProjection = prevActivityState.agentStatusByPaneKey?.projection ?? null
    projectionCursor = watchedProjection ? watchedProjection.worktreeChanges.cursor() : 0
    stopActivityApp = subscribeAppStoreKeys(worktreeActivityFields, onActivityStoreUpdate)
    stopActivityArchived = subscribeArchivedPanes(onArchivedUpdate)
  }
  return () => {
    if (!bucket.delete(entry)) {
      return
    }
    if (bucket.size === 0) {
      activityListenersByWorktree.delete(worktreeId)
    }
    if (activityListenersByWorktree.size === 0) {
      stopActivityApp?.()
      stopActivityApp = undefined
      stopActivityArchived?.()
      stopActivityArchived = undefined
      prevActivityState = null
      prevArchivedPanes = null
      watchedProjection = null
      projectionCursor = 0
    }
  }
}
