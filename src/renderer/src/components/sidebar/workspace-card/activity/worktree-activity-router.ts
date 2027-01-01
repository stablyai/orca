import { useAppStore } from '@/store/index'
import { subscribeAppStoreKeys } from '@/store/use-app-store-keys'
import {
  SEAM_SCOPED_TAB_RECORD_FIELDS,
  SEAM_TAB_MAP_FIELDS
} from '@/store/workspace-layout/seam-record-fields'
import type { AppState } from '@/store/types'
import type { AgentStatusProjection } from '@/store/slices/agent-status/projection/agent-status-projection'
import { workspaceOwnerKeys } from '@/lib/workspace/ownership/worktree-runtime-owner-state'
import {
  collectTabKeyedWorktrees,
  collectTabMapWorktrees,
  createWorktreeListenerHub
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

const TAB_KEYED_ACTIVITY_FIELDS = [
  SEAM_SCOPED_TAB_RECORD_FIELDS[0],
  SEAM_SCOPED_TAB_RECORD_FIELDS[1],
  SEAM_SCOPED_TAB_RECORD_FIELDS[2]
] as const

type ArchivedPanes = ReturnType<typeof useUnifiedThreads.getState>['archivedPanes']
type ActivityBaseline = {
  state: AppState
  archived: ArchivedPanes
  projection: AgentStatusProjection | null
  cursor: number
}

const paneKeyToTabId = (key: string): string | null => parsePaneKey(key)?.tabId ?? null

function readActivityBaseline(): ActivityBaseline {
  const state = useAppStore.getState()
  const projection = state.agentStatusByPaneKey?.projection ?? null
  return {
    state,
    archived: useUnifiedThreads.getState().archivedPanes,
    projection,
    cursor: projection ? projection.worktreeChanges.cursor() : 0
  }
}

function computeActivityAffected(
  prev: ActivityBaseline,
  next: ActivityBaseline
): Set<string> | null {
  if (
    next.archived !== prev.archived ||
    next.state.wslHostStatuses !== prev.state.wslHostStatuses ||
    next.state.browserTabsByWorktree !== prev.state.browserTabsByWorktree ||
    next.state.structuredChatSleptAtByPaneKey !== prev.state.structuredChatSleptAtByPaneKey ||
    !next.projection ||
    next.projection !== prev.projection
  ) {
    return null
  }
  for (const key of workspaceOwnerKeys) {
    if (next.state[key] !== prev.state[key]) {
      return null
    }
  }
  const affected = new Set<string>()
  if (next.cursor !== prev.cursor) {
    const delta = next.projection.worktreeChanges.since(prev.cursor)
    if (delta === null) {
      return null
    }
    for (const worktreeId of delta) {
      affected.add(worktreeId)
    }
  }
  for (const key of SEAM_TAB_MAP_FIELDS) {
    if (!collectTabMapWorktrees(prev.state[key], next.state[key], affected)) {
      return null
    }
  }
  const { tabsByWorktree } = next.state
  for (const key of TAB_KEYED_ACTIVITY_FIELDS) {
    if (!collectTabKeyedWorktrees(prev.state[key], next.state[key], tabsByWorktree, affected)) {
      return null
    }
  }
  return collectTabKeyedWorktrees(
    prev.state.paneForegroundAgentByPaneKey,
    next.state.paneForegroundAgentByPaneKey,
    tabsByWorktree,
    affected,
    paneKeyToTabId
  )
    ? affected
    : null
}

export const subscribeWorktreeActivityFor = createWorktreeListenerHub(
  'Worktree status observer failed',
  (notify) => {
    let baseline = readActivityBaseline()
    const stopApp = subscribeAppStoreKeys(worktreeActivityFields, () => {
      const next = readActivityBaseline()
      const affected = computeActivityAffected(baseline, next)
      baseline = next
      notify(affected)
    })
    const stopArchived = subscribeArchivedPanes(() => {
      const archived = useUnifiedThreads.getState().archivedPanes
      if (archived === baseline.archived) {
        return
      }
      baseline = { ...baseline, archived }
      notify(null)
    })
    return () => {
      stopApp()
      stopArchived()
    }
  }
)
