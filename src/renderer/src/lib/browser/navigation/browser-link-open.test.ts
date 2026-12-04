import { expect, it, vi } from 'vitest'
import { FLOATING_TERMINAL_WORKTREE_ID } from '../../../../../shared/workspace/identity/floating-workspace-id'
import type { AppState } from '@/store/types'
import { selectBrowserLinkDestination } from './browser-link-destination'
import { resolveHttpLinkBrowserPlacement } from './http-link-browser-placement'

// An empty workspace: no browser tab, group or layout yet, so the real selector picks a new tab.
const state = vi.hoisted(() => ({
  repos: [],
  worktreesByRepo: {},
  settings: null,
  activeOrcaProfileId: null,
  getKnownWorktreeById: () => undefined,
  browserSessionProfilesByHostId: {},
  groupsByWorktree: {},
  layoutByWorktree: {},
  activeGroupIdByWorktree: {},
  unifiedTabsByWorktree: {},
  browserTabsByWorktree: {},
  browserPagesByWorkspace: {},
  createBrowserTab: (): never => {
    throw new Error('tab refused for https://example.com/?token=fixture-secret')
  }
}))
vi.mock('@/store/index', () => ({
  useAppStore: { getState: () => state, subscribe: () => () => {} }
}))
vi.mock('@/store', () => ({ useAppStore: { getState: () => state } }))
vi.mock('./browser-link-reveal', () => ({
  captureBrowserLinkReveal: () => ({ canReveal: () => true, dispose: () => {} })
}))

const { openLocalBrowserLink } = await import('./browser-link-open')

it('opens browser links in the occupied floating group and beside the occupied regular group', () => {
  function placeBrowserLinks(worktreeId: string) {
    const workspaceState = {
      ...state,
      groupsByWorktree: {
        [worktreeId]: [
          { id: 'source', worktreeId, activeTabId: 'terminal', tabOrder: ['terminal'] }
        ]
      },
      layoutByWorktree: { [worktreeId]: { type: 'leaf' as const, groupId: 'source' } },
      activeGroupIdByWorktree: { [worktreeId]: 'source' },
      unifiedTabsByWorktree: {
        [worktreeId]: [
          {
            id: 'terminal',
            entityId: 'terminal-entity',
            groupId: 'source',
            worktreeId,
            contentType: 'terminal' as const,
            label: 'Terminal',
            customLabel: null,
            color: null,
            sortOrder: 0,
            createdAt: 0
          }
        ]
      }
    }
    return {
      browserDestination: selectBrowserLinkDestination(
        workspaceState as AppState,
        {
          worktreeId,
          executionHostId: 'local',
          browserRuntimeEnvironmentId: null,
          profileHostId: 'local',
          sessionProfileId: null,
          sessionPartition: null,
          resource: { kind: 'website', url: 'https://example.com/' }
        },
        null
      ),
      httpLink: resolveHttpLinkBrowserPlacement(workspaceState, worktreeId)
    }
  }

  expect.soft(placeBrowserLinks(FLOATING_TERMINAL_WORKTREE_ID)).toEqual({
    browserDestination: { status: 'ready', groupId: 'source', match: null },
    httpLink: { targetGroupId: 'source' }
  })
  const split = { sourceGroupId: 'source', splitDirection: 'right', activate: false }
  expect(placeBrowserLinks('regular-worktree')).toEqual({
    browserDestination: { status: 'ready', split, match: null },
    httpLink: { split }
  })
})

it("a desktop tab the store refuses reports a create failure, not a bare 'failed'", async () => {
  const outcome = await openLocalBrowserLink({
    destination: {
      worktreeId: 'wt',
      executionHostId: 'local',
      browserRuntimeEnvironmentId: null,
      profileHostId: 'local',
      sessionProfileId: null,
      sessionPartition: null,
      resource: { kind: 'website', url: 'https://example.com/' }
    },
    context: { linkIntent: null },
    url: 'https://example.com/',
    ownsRoute: () => true
  })
  expect(outcome).toEqual({ status: 'failed', cause: 'client-create-rejected' })
})
