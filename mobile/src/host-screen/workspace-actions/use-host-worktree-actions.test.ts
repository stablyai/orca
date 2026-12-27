// Wrong write: Home opens a row's menu over a list the hook never reads, and Unpin must not pin.
import { createElement } from 'react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, create } from 'react-test-renderer'
import { expect, it, vi } from 'vitest'
import { createFakeRpcClient } from '../../mobile-web-shell/test-support/bridge-host-test-fakes'
import { mountFixture } from '../../test-support/rpc-recording/react-mounting/recorder-fixture-shape'
import type { Worktree } from '../../worktree/workspace-list/workspace-list-types'
import type { HostScreenState } from '../use-host-screen-state'
import { useHostWorktreeActions } from './use-host-worktree-actions'

type Args = Parameters<typeof useHostWorktreeActions>[0]

vi.mock('react-native', () => ({ Platform: { OS: 'ios' } }))
vi.mock('@react-native-async-storage/async-storage', () => ({ default: {} }))
vi.mock('../../host-catalog/host-removal-lifecycle', () => ({ removeHostAndCloseClient: vi.fn() }))
vi.mock('../../worktree/execution-hosts/relay-hosts-feed', () => ({ relayHostsFeed: () => null }))
vi.mock('../../query/host-mutation', () => ({
  defineHostMutation: (definition: unknown) => definition,
  useHostMutation: () => ({ mutate: async () => {} })
}))

const pinnedRow = mountFixture<Worktree>({
  worktreeId: 'repo-1::/w/feature',
  repoId: 'repo-1',
  repo: 'marlin',
  displayName: 'feature',
  branch: 'feature',
  isPinned: true
})

it('unpins the pinned row a list elsewhere shows, whatever this unread list holds', () => {
  const fake = createFakeRpcClient()
  const actions: ReturnType<typeof useHostWorktreeActions>[] = []
  const state = mountFixture<HostScreenState>({
    clientRef: { current: fake },
    desktopRepos: [],
    pinnedIds: new Set<string>(),
    serverWorkspaces: { hosts: [], worktrees: [] },
    setLastKnownWorktrees: () => {},
    setPinnedIds: () => {},
    setWorktrees: () => {},
    worktrees: [{ ...pinnedRow, isPinned: false }]
  })
  const Screen = () => {
    actions.push(
      useHostWorktreeActions({
        client: fake,
        connState: 'connected',
        embedded: false,
        fetchWorktrees: async () => {},
        forgetHostClient: mountFixture<Args['forgetHostClient']>(() => {}),
        hostCapabilities: [],
        // Without a host id the hook leaves the phone's own pin store alone.
        hostId: undefined,
        onRowTaken: () => {},
        pathname: '/',
        router: mountFixture<Args['router']>({}),
        state
      })
    )
    return null
  }
  const client = new QueryClient()
  let screen: ReturnType<typeof create> | undefined
  act(() => {
    screen = create(createElement(QueryClientProvider, { client }, createElement(Screen)))
  })
  act(() => actions.at(-1)?.togglePin(pinnedRow))
  expect(fake.requests.map(({ args }) => args)).toEqual([
    ['worktree.set', { worktree: 'id:repo-1::/w/feature', isPinned: false }]
  ])
  act(() => screen?.unmount())
})
