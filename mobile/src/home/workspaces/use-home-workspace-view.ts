import { useCallback, useEffect, useLayoutEffect, useMemo, useRef } from 'react'
import { getWorktreeCardModeUpdates } from '../../../../src/shared/worktree/row-display/card-properties'
import { NO_WORKSPACE_ROW_FILTERS } from '../../../../src/shared/workspace-view/workspace-row-filters'
import {
  useSerializedStoredState,
  type StoredWriteQueue
} from '../../storage/use-serialized-stored-state'
import { getMobileWorkspaceLineageGroupKey } from '../../worktree/agent-lineage/mobile-workspace-lineage'
import type {
  FilterState,
  WorkspaceListItem
} from '../../worktree/workspace-list/workspace-list-types'
import type { MobileViewState } from '../../worktree/workspace-list/workspace-view-settings'
import type { WorkspaceOptionsModel } from '../../host-screen/workspace-options/workspace-options-model'
import {
  DEFAULT_HOME_WORKSPACE_VIEW,
  loadHomeWorkspaceView,
  saveHomeWorkspaceView,
  type HomeWorkspaceView
} from './home-workspace-view'

// Distinct from a completed read that returns the default view.
const LOADING_VIEW = { ...DEFAULT_HOME_WORKSPACE_VIEW }
const workspaceWrites: StoredWriteQueue<HomeWorkspaceView> = {}

export type HomeWorkspaceSettings = WorkspaceOptionsModel['settings'] & {
  setGroupBy: (groupBy: MobileViewState['groupBy'] | 'computer') => void
  setVisibleComputers: (ids: readonly string[] | null) => void
  toggleCollapsed: (key: string) => void
  toggleWorktreeLineage: (item: WorkspaceListItem) => void
}

/** Home's workspace view and its setters, mirroring a desktop list's but kept on this phone. */
export function useHomeWorkspaceView(): {
  ready: boolean
  value: HomeWorkspaceView
  settings: HomeWorkspaceSettings
} {
  const stored = useSerializedStoredState(
    LOADING_VIEW,
    loadHomeWorkspaceView,
    saveHomeWorkspaceView,
    workspaceWrites
  )
  const { refresh, setValue, persist } = stored
  useEffect(() => refresh(), [refresh])
  const latest = useRef(stored.value)
  useLayoutEffect(() => {
    latest.current = stored.value
  }, [stored.value])

  const update = useCallback(
    (change: (current: HomeWorkspaceView) => HomeWorkspaceView) => {
      if (latest.current === LOADING_VIEW) {
        return
      }
      const next = change(latest.current)
      latest.current = next
      setValue(next)
      persist(next)
    },
    [setValue, persist]
  )
  const patchView = useCallback(
    (patch: Partial<MobileViewState>) =>
      update((current) => ({ ...current, view: { ...current.view, ...patch } })),
    [update]
  )
  const setFilter = useCallback(
    <Key extends keyof FilterState>(key: Key, value: FilterState[Key]) =>
      update((current) => ({
        ...current,
        view: { ...current.view, filters: { ...current.view.filters, [key]: value } }
      })),
    [update]
  )
  const toggleCollapsed = useCallback(
    (key: string) =>
      update((current) => {
        const groups = current.view.collapsedGroups
        const collapsedGroups = groups.includes(key)
          ? groups.filter((candidate) => candidate !== key)
          : [...groups, key]
        return { ...current, view: { ...current.view, collapsedGroups } }
      }),
    [update]
  )

  const settings = useMemo<HomeWorkspaceSettings>(
    () => ({
      setFilter,
      toggleRepoFilter: (repoId) => {
        const current = latest.current.view.filters.filterRepoIds
        setFilter(
          'filterRepoIds',
          current.includes(repoId) ? current.filter((id) => id !== repoId) : [...current, repoId]
        )
      },
      clearFilters: () =>
        update((current) => ({
          ...current,
          view: { ...current.view, filters: NO_WORKSPACE_ROW_FILTERS },
          visibleComputerIds: null
        })),
      handleSortChange: (sortBy) => patchView({ sortBy }),
      setGroupBy: (groupBy) =>
        update((current) =>
          groupBy === 'computer'
            ? { ...current, groupByComputer: true }
            : { ...current, groupByComputer: false, view: { ...current.view, groupBy } }
        ),
      setProjectOrderBy: (projectOrderBy) => patchView({ projectOrderBy }),
      setAgentActivityDisplayMode: (agentActivityDisplayMode) =>
        patchView({ agentActivityDisplayMode }),
      toggleCardProperty: (property) => {
        const current = latest.current.view.worktreeCardProperties
        patchView({
          worktreeCardProperties: current.includes(property)
            ? current.filter((candidate) => candidate !== property)
            : [...current, property]
        })
      },
      setCardLayout: (layout) => {
        const updates = getWorktreeCardModeUpdates(layout === 'compact' ? 'Compact' : 'Default')
        patchView({
          worktreeCardProperties: updates.ui.worktreeCardProperties,
          compactWorktreeCards: updates.settings.compactWorktreeCards
        })
      },
      setVisibleComputers: (ids) => update((current) => ({ ...current, visibleComputerIds: ids })),
      toggleCollapsed,
      toggleWorktreeLineage: ({ row, view }) =>
        toggleCollapsed(view.lineageGroupKey ?? getMobileWorkspaceLineageGroupKey(row))
    }),
    [setFilter, update, patchView, toggleCollapsed]
  )
  return { ready: stored.value !== LOADING_VIEW, value: stored.value, settings }
}
