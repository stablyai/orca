import { afterEach, expect, it, vi } from 'vitest'
import { toRuntimeExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import { useAppStore } from '@/store'
import { makeBrowserTab } from '../browser-tab.test-fixture'

const ENV_ID = 'env-profile-switch'
const REPO_ID = 'repo-remote'
const WORKTREE_ID = `${REPO_ID}::/srv/ws-1`

afterEach(() => {
  vi.unstubAllGlobals()
})

it('saves the profile picked for a desktop-only tab on a paired server before the server echoes it', () => {
  const savePureClientDesktopOverlay = vi.fn(() => Promise.resolve())
  vi.stubGlobal('window', { api: { session: { savePureClientDesktopOverlay } } })
  useAppStore.setState({
    repos: [
      {
        id: REPO_ID,
        path: '/srv/repo',
        displayName: 'repo',
        badgeColor: '#000',
        addedAt: 0,
        executionHostId: toRuntimeExecutionHostId(ENV_ID)
      }
    ],
    browserTabsByWorktree: {
      [WORKTREE_ID]: [
        makeBrowserTab({
          id: 'mine',
          worktreeId: WORKTREE_ID,
          url: 'https://example.com/',
          sessionProfileId: 'work',
          clientHost: { browserHostClientId: 'host-a', desktopOnly: true, savedAt: 1 }
        }),
        makeBrowserTab({ id: 'server', worktreeId: WORKTREE_ID, url: 'https://example.com/' })
      ]
    }
  })

  useAppStore.getState().switchBrowserTabProfile('mine', 'personal', 'persist:personal')
  expect(savePureClientDesktopOverlay).toHaveBeenCalledWith(ENV_ID, {
    browserTabMetaSet: {
      mine: { sessionProfileId: 'personal', sessionPartition: 'persist:personal' }
    }
  })

  // A tab the server runs keeps the server's say over its profile.
  savePureClientDesktopOverlay.mockClear()
  useAppStore.getState().switchBrowserTabProfile('server', 'personal', 'persist:personal')
  expect(savePureClientDesktopOverlay).not.toHaveBeenCalled()
})
