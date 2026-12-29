import type { AppState } from '../../../store/types'
import type {
  BrowserPage,
  BrowserWorkspace
} from '../../../../../shared/browser/workspaces/browser-workspace-types'
import { selectWorktreesByRepo } from '@/store/workspaces/catalog/workspace-record-fields'
import {
  createReposSessionOwnershipProjection,
  createWorktreesSessionOwnershipProjection
} from '../ownership/worktree-catalog-ownership-equality'
import { createBrowserSessionHandlesProjection } from './browser-session-handles-projection'
import {
  projectLastKnownRelayPtyIdForSession,
  projectPtyIdsByTabIdForSession
} from './main-owned-terminal-layout-keyed'
import {
  createBrowserSessionHistoryProjection,
  createBrowserSessionTabsProjection,
  createTerminalSessionTabsProjection,
  createUnifiedSessionTabsProjection,
  type SessionFields,
  type SessionWriteBaseline
} from './session-write-tab-changes'
import { SESSION_RELEVANT_FIELDS } from './workspace-session'

export function hasStoredSessionFieldChange(
  { stored }: SessionWriteBaseline,
  state: AppState
): boolean {
  return SESSION_RELEVANT_FIELDS.some((field) => stored[field] !== state[field])
}

function pickSessionFields(state: AppState): SessionFields {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: every SessionRelevantField is listed in SESSION_RELEVANT_FIELDS.
  return Object.fromEntries(
    SESSION_RELEVANT_FIELDS.map((field) => [field, state[field]])
  ) as SessionFields
}

export function createSessionWriteBaselineReader() {
  const terminalTabs = createTerminalSessionTabsProjection()
  const unifiedTabs = createUnifiedSessionTabsProjection()
  const browserTabs = createBrowserSessionTabsProjection<BrowserWorkspace>()
  const browserPages = createBrowserSessionTabsProjection<BrowserPage>()
  const browserHistory = createBrowserSessionHistoryProjection()
  const browserHandles = createBrowserSessionHandlesProjection()
  const reposOwnership = createReposSessionOwnershipProjection<AppState['repos']>()
  const worktreesOwnership =
    createWorktreesSessionOwnershipProjection<AppState['worktreesByRepo']>()

  return {
    read: (state: AppState, previous: SessionWriteBaseline | null): SessionWriteBaseline => {
      const stored = pickSessionFields(state)
      return {
        stored,
        saved: {
          ...stored,
          tabsByWorktree: terminalTabs.project(state.tabsByWorktree),
          unifiedTabsByWorktree: unifiedTabs.project(state.unifiedTabsByWorktree),
          browserTabsByWorktree: browserTabs.project(state.browserTabsByWorktree),
          browserPagesByWorkspace: browserPages.project(state.browserPagesByWorkspace),
          browserUrlHistory: browserHistory(state.browserUrlHistory),
          remoteBrowserPageHandlesByPageId: browserHandles(state.remoteBrowserPageHandlesByPageId),
          repos: reposOwnership(state.repos),
          worktreesByRepo: worktreesOwnership(selectWorktreesByRepo(state)),
          ptyIdsByTabId: projectPtyIdsByTabIdForSession(
            previous?.stored.ptyIdsByTabId ?? null,
            previous?.saved.ptyIdsByTabId ?? null,
            state.ptyIdsByTabId
          ),
          lastKnownRelayPtyIdByTabId: projectLastKnownRelayPtyIdForSession(
            previous?.stored.lastKnownRelayPtyIdByTabId ?? null,
            previous?.saved.lastKnownRelayPtyIdByTabId ?? null,
            state.lastKnownRelayPtyIdByTabId,
            previous?.stored.tabsByWorktree ?? null,
            state.tabsByWorktree,
            state.ptyIdsByTabId
          )
        }
      }
    },
    withUnifiedTabs: (
      { stored, saved }: SessionWriteBaseline,
      tabs: AppState['unifiedTabsByWorktree']
    ): SessionWriteBaseline => ({
      stored: { ...stored, unifiedTabsByWorktree: tabs },
      saved: { ...saved, unifiedTabsByWorktree: unifiedTabs.project(tabs) }
    })
  }
}
