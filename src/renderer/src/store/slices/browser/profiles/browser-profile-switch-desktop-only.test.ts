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

it('switches a desktop-only tab’s profile in this window at once and tells the server only as a record', () => {
  vi.stubGlobal('window', { api: { session: {} } })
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
        makeBrowserTab({
          id: 'server',
          worktreeId: WORKTREE_ID,
          url: 'https://example.com/',
          sessionProfileId: 'work'
        })
      ]
    }
  })
  const profileOf = (id: string) =>
    useAppStore.getState().browserTabsByWorktree[WORKTREE_ID]?.find((t) => t.id === id)
      ?.sessionProfileId

  useAppStore.getState().switchBrowserTabProfile('mine', 'personal', 'persist:personal')
  // No server echo needed: a frame redraw keeps this window's choice.
  expect(profileOf('mine')).toBe('personal')
  expect(sent.commands).toEqual([
    {
      type: 'setBrowserTabProfile',
      browserTabId: 'mine',
      profileId: 'personal',
      sessionPartition: 'persist:personal'
    }
  ])

  // A tab the server runs switches when the server's frame says so.
  useAppStore.getState().switchBrowserTabProfile('server', 'personal', 'persist:personal')
  expect(profileOf('server')).toBe('work')
  expect(sent.commands).toHaveLength(2)
})
