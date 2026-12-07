import type { AppState } from '../../../store/types'
import { selectWorktreesByRepo } from '@/store/workspaces/catalog/workspace-record-fields'
import {
  createReposSessionOwnershipProjection,
  createWorktreesSessionOwnershipProjection
} from '../ownership/worktree-catalog-ownership-equality'
import { createBrowserSessionHandlesProjection } from './browser-session-handles-projection'
import {
  createTerminalSessionTabsProjection,
  createUnifiedSessionTabsProjection,
  resolveSessionFieldChangeScope,
  type TitleChangeScope
} from './session-write-tab-changes'
import { SESSION_RELEVANT_FIELDS, type SessionRelevantField } from './workspace-session'

type TabsByWorktree = AppState['tabsByWorktree']
type UnifiedTabsByWorktree = AppState['unifiedTabsByWorktree']

/** Stateful projected-field baseline tracker for `createSessionWriteSubscriber`. */
export function createSessionWriteBaseline() {
  let prev: Record<string, unknown> | null = null
  let prevTerminalTabs: TabsByWorktree | null = null
  let prevUnifiedTabs: UnifiedTabsByWorktree | null = null
  let prevTabsSource: TabsByWorktree | null = null
  let prevUnifiedTabsSource: UnifiedTabsByWorktree | null = null
  let prevBrowserHandlesSource: AppState['remoteBrowserPageHandlesByPageId'] | null = null
  let prevReposSource: AppState['repos'] | null = null
  let prevWorktreesSource: AppState['worktreesByRepo'] | null = null

  const terminalTabsProjection = createTerminalSessionTabsProjection()
  const unifiedTabsProjection = createUnifiedSessionTabsProjection()
  const browserHandlesProjection = createBrowserSessionHandlesProjection()
  const reposOwnershipProjection = createReposSessionOwnershipProjection<AppState['repos']>()
  const worktreesOwnershipProjection =
    createWorktreesSessionOwnershipProjection<AppState['worktreesByRepo']>()

  const hasIdentityChange = (state: AppState): boolean => {
    if (prev === null) {
      return true
    }
    const worktrees = selectWorktreesByRepo(state)
    for (const key of SESSION_RELEVANT_FIELDS) {
      const unchanged =
        key === 'tabsByWorktree'
          ? state.tabsByWorktree === prevTabsSource
          : key === 'unifiedTabsByWorktree'
            ? state.unifiedTabsByWorktree === prevUnifiedTabsSource
            : key === 'remoteBrowserPageHandlesByPageId'
              ? state.remoteBrowserPageHandlesByPageId === prevBrowserHandlesSource
              : key === 'repos'
                ? state.repos === prevReposSource
                : key === 'worktreesByRepo'
                  ? worktrees === prevWorktreesSource
                  : prev[key] === state[key]
      if (!unchanged) {
        return true
      }
    }
    return false
  }

  const projectState = (state: AppState) => {
    const worktrees = selectWorktreesByRepo(state)
    const terminalTabs = terminalTabsProjection.project(state.tabsByWorktree)
    const unifiedTabs = unifiedTabsProjection.project(state.unifiedTabsByWorktree)
    const next: Record<string, unknown> = {}
    for (const key of SESSION_RELEVANT_FIELDS) {
      const value = state[key]
      next[key] =
        key === 'tabsByWorktree'
          ? terminalTabs
          : key === 'unifiedTabsByWorktree'
            ? unifiedTabs
            : key === 'remoteBrowserPageHandlesByPageId'
              ? browserHandlesProjection(state.remoteBrowserPageHandlesByPageId)
              : key === 'repos'
                ? reposOwnershipProjection(state.repos)
                : key === 'worktreesByRepo'
                  ? worktreesOwnershipProjection(worktrees)
                  : value
    }
    return { worktrees, terminalTabs, unifiedTabs, next }
  }

  const recordSources = (state: AppState, projected: ReturnType<typeof projectState>): void => {
    prevTabsSource = state.tabsByWorktree
    prevUnifiedTabsSource = state.unifiedTabsByWorktree
    prevTerminalTabs = projected.terminalTabs
    prevUnifiedTabs = projected.unifiedTabs
    prevBrowserHandlesSource = state.remoteBrowserPageHandlesByPageId
    prevReposSource = state.repos
    prevWorktreesSource = projected.worktrees
  }

  return {
    hasIdentityChange,
    diff(
      state: AppState,
      persistKeyed: boolean
    ): {
      readonly changed: readonly {
        readonly field: SessionRelevantField
        readonly scope: TitleChangeScope | 'whole'
      }[]
      readonly commit: () => void
    } {
      const projected = projectState(state)
      const changedFields =
        prev === null
          ? [...SESSION_RELEVANT_FIELDS]
          : SESSION_RELEVANT_FIELDS.filter((key) => prev?.[key] !== projected.next[key])
      const changed = changedFields.map((field) => ({
        field,
        scope: resolveSessionFieldChangeScope({
          field,
          persistKeyed,
          prevTerminalTabs,
          terminalTabs: projected.terminalTabs,
          prevTabsSource,
          tabsSource: state.tabsByWorktree,
          prevUnifiedTabs,
          unifiedTabs: projected.unifiedTabs,
          prevUnifiedTabsSource,
          unifiedTabsSource: state.unifiedTabsByWorktree
        })
      }))
      // Equivalent projections still consume the new source identities.
      recordSources(state, projected)
      return {
        changed,
        commit: () => {
          prev = projected.next
        }
      }
    },
    absorb(state: AppState): void {
      const projected = projectState(state)
      recordSources(state, projected)
      prev = projected.next
    }
  }
}
