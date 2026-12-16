import { afterEach, expect, it, vi } from 'vitest'

const sent = vi.hoisted(() => ({ commands: [] as unknown[] }))
vi.mock('../tabs/browser-layout-owner-commands', () => ({
  sendBrowserLayoutCommand: (_get: unknown, _worktreeId: string, command: unknown) => {
    sent.commands.push(command)
    return true
  }
}))
import { toRuntimeExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import { useAppStore } from '@/store'
import { makeBrowserTab } from '../browser-tab.test-fixture'

const ENV_ID = 'env-profile-switch'
const REPO_ID = 'repo-remote'
const WORKTREE_ID = `${REPO_ID}::/srv/ws-1`

afterEach(() => {
  vi.unstubAllGlobals()
  sent.commands.length = 0
})

it('sends a desktop-only tab’s profile switch to the server only once main has saved it', async () => {
  let finishSave: () => void = () => {}
  const savePureClientDesktopOverlay = vi.fn(
    () => new Promise<void>((resolve) => (finishSave = resolve))
  )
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
  // Main may still be loading its overlay: the server must not echo the switch before it is saved.
  expect(sent.commands).toEqual([])
  finishSave()
  await vi.waitFor(() => expect(sent.commands).toHaveLength(1))
  expect(sent.commands[0]).toMatchObject({ type: 'setBrowserTabProfile', profileId: 'personal' })

  // A tab the server runs keeps the server's say over its profile, and switches at once.
  savePureClientDesktopOverlay.mockClear()
  useAppStore.getState().switchBrowserTabProfile('server', 'personal', 'persist:personal')
  expect(savePureClientDesktopOverlay).not.toHaveBeenCalled()
  expect(sent.commands).toHaveLength(2)
})
