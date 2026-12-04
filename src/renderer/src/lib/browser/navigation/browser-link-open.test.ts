import { expect, it, vi } from 'vitest'
import { FLOATING_TERMINAL_WORKTREE_ID } from '../../../../../shared/workspace/identity/floating-workspace-id'
import { useAppStore } from '@/store'
import type { AppState } from '@/store/types'
import { selectBrowserLinkDestination } from './browser-link-destination'
import { openLocalBrowserLink } from './browser-link-open'
import { resolveHttpLinkBrowserPlacement } from './http-link-browser-placement'

it('opens browser links in the occupied floating group and beside the occupied regular group', () => {
  function placeBrowserLinks(worktreeId: string) {
    const workspaceState: AppState = {
      ...useAppStore.getInitialState(),
      groupsByWorktree: {
        [worktreeId]: [
          { id: 'source', worktreeId, activeTabId: 'terminal', tabOrder: ['terminal'] }
        ]
      },
      layoutByWorktree: { [worktreeId]: { type: 'leaf', groupId: 'source' } },
      activeGroupIdByWorktree: { [worktreeId]: 'source' },
      unifiedTabsByWorktree: {
        [worktreeId]: [
          {
            id: 'terminal',
            entityId: 'terminal-entity',
            groupId: 'source',
            worktreeId,
            contentType: 'terminal',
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
        workspaceState,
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
  const storeRead = vi.spyOn(useAppStore, 'getState').mockReturnValue({
    ...useAppStore.getInitialState(),
    createBrowserTab: (): never => {
      throw new Error('tab refused for https://example.com/?token=fixture-secret')
    }
  })
  try {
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
  } finally {
    storeRead.mockRestore()
  }
})
