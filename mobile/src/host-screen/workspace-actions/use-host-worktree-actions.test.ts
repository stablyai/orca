// Wrong write: Home opens a row's menu over a list the hook never reads, and Unpin must not pin.
import { createElement } from 'react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, create } from 'react-test-renderer'
import { expect, it, vi } from 'vitest'
import {
  createFakeRpcClient,
  rpcSuccess
} from '../../mobile-web-shell/test-support/bridge-host-test-fakes'
import { mountFixture } from '../../test-support/mount-fixture'
import type { Worktree } from '../../worktree/workspace-list/workspace-list-types'
import type { HostScreenState } from '../use-host-screen-state'
import { useHostWorktreeActions } from './use-host-worktree-actions'

type Args = Parameters<typeof useHostWorktreeActions>[0]

vi.mock('react-native', () => ({ Platform: { OS: 'ios' } }))
vi.mock('@react-native-async-storage/async-storage', () => ({ default: {} }))
vi.mock('../../host-catalog/host-removal-lifecycle', () => ({ removeHostAndCloseClient: vi.fn() }))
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

function mountHome() {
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
        hostStatusKnown: true,
        // Without a host id the hook leaves the phone's own pin store alone.
        hostId: undefined,
        leaveHostList: () => {},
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
  return {
    fake,
    actions: () => actions.at(-1),
    writes: () => fake.requests.map(({ args }) => args),
    unmount: () => act(() => screen?.unmount())
  }
}

it('unpins the pinned row a list elsewhere shows, whatever this unread list holds', async () => {
  const home = mountHome()
  await act(async () => home.actions()?.togglePin(pinnedRow))
  expect(home.writes()).toEqual([
    ['worktree.set', { worktree: 'id:repo-1::/w/feature', isPinned: false }]
  ])
  home.unmount()
})

// Race: the desktop undoes a tap before Home reads again, so that read keeps this same row object.
it.each([true, false])(
  'goes by the row, not an earlier tap, once the desktop undid the tap (pinned: %s)',
  async (isPinned) => {
    const row = { ...pinnedRow, isPinned }
    const home = mountHome()
    await act(async () => home.actions()?.togglePin(row))
    await act(async () => home.fake.requests[0].resolve(rpcSuccess('1', {})))
    expect(home.actions()?.isRowPinned(row)).toBe(isPinned)
    await act(async () => home.actions()?.togglePin(row))
    const write = ['worktree.set', { worktree: 'id:repo-1::/w/feature', isPinned: !isPinned }]
    expect(home.writes()).toEqual([write, write])
    home.unmount()
  }
)
