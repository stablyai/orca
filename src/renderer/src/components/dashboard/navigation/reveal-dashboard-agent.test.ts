// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { useAppStore } from '@/store/index'
import { TEST_REPO } from '@/store/repos/repo.test-fixture'
import { makeWorktree } from '@/store/slices/worktrees/worktree.test-fixture'
import type { Tab } from '../../../../../shared/workspace-layout/tab-groups/tab-types'
import { revealDashboardAgent } from './reveal-dashboard-agent'

const initialSnapshot = useAppStore.getState()
let originalApi: typeof window.api

beforeEach(() => {
  originalApi = window.api
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test stub only supplies window.api.gh.enqueuePRRefresh read during activation.
  window.api = {
    ...originalApi,
    gh: {
      ...originalApi?.gh,
      enqueuePRRefresh: () => Promise.resolve({ kind: 'queued' } as const)
    }
  } as typeof window.api
})

afterEach(() => {
  window.api = originalApi
  useAppStore.setState(initialSnapshot, true)
})

describe('revealDashboardAgent', () => {
  it('leaves the Activity sidebar body, lifts hiding filters, and reveals the workspace in Projects', () => {
    const repoId = TEST_REPO.id
    const worktreeId = `${repoId}::/tmp/wt-cli`
    const tabId = 'tab-wt-cli'
    const tab: Tab = {
      id: tabId,
      worktreeId,
      groupId: 'grp-wt-cli',
      contentType: 'terminal',
      entityId: tabId,
      label: 'Terminal',
      customLabel: null,
      color: null,
      sortOrder: 0,
      createdAt: 1_000,
      isPinned: false,
      isPreview: false
    }
    useAppStore.setState({
      repos: [TEST_REPO],
      sidebarBody: 'agents',
      activeView: 'terminal',
      activeRepoId: repoId,
      activeWorktreeId: null,
      hideCliCreatedWorkspaces: true,
      worktreesByRepo: {
        [repoId]: [
          makeWorktree({
            id: worktreeId,
            repoId,
            path: '/tmp/wt-cli',
            cliProvenance: { kind: 'created-by-cli', createdAt: 1_000 }
          })
        ]
      },
      tabsByWorktree: {
        [worktreeId]: [
          {
            id: tabId,
            ptyId: 'pty-wt-cli',
            worktreeId,
            title: 'Terminal',
            customTitle: null,
            color: null,
            sortOrder: 0,
            createdAt: 1_000
          }
        ]
      },
      ptyIdsByTabId: { [tabId]: ['pty-wt-cli'] },
      unifiedTabsByWorktree: { [worktreeId]: [tab] },
      groupsByWorktree: {
        [worktreeId]: [
          {
            id: tab.groupId,
            worktreeId,
            activeTabId: tabId,
            tabOrder: [tabId],
            recentTabIds: [tabId]
          }
        ]
      },
      activeGroupIdByWorktree: { [worktreeId]: tab.groupId }
    })

    expect(
      revealDashboardAgent({
        repoId,
        worktreeId,
        tabId,
        leafId: null,
        executionHostId: undefined
      })
    ).toBe(true)

    const state = useAppStore.getState()
    expect(state.sidebarBody).toBe('workspaces')
    expect(state.hideCliCreatedWorkspaces).toBe(false)
    expect(state.pendingRevealWorktree?.worktreeId).toBe(worktreeId)
  })
})
