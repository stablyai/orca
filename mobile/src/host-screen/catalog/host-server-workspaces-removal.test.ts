import { expect, it, vi } from 'vitest'
import type { MobileRelayHost } from '../../../../src/shared/remote-runtime/relay/mobile-relay-hosts-contract'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import type { Worktree } from '../../worktree/workspace-list/workspace-list-types'

vi.mock('react-native', () => ({ Platform: { OS: 'ios' }, AppState: {} }))

let failRead: ((hosts: null) => void) | undefined
vi.mock('../../worktree/execution-hosts/relay-hosts-feed', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  relayHostsFeed: () => ({
    readAll: () => new Promise<null>((resolve) => (failRead = resolve)),
    getSnapshot: () => null
  })
}))

const { HOST_LIST_TARGET, hostServerWorkspacesQuery } = await import('./host-list-queries')
const { recordServerProjectRemoval, serverReadMark, settleServerProjectRemovals } =
  await import('../../worktree/execution-hosts/server-project-removals')

it('a read whose captured rows predate a removal made during its yield never returns them', async () => {
  const host: MobileRelayHost = {
    hostId: 'runtime:a',
    label: 'a',
    health: 'available',
    relay: 'ready'
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the removal filter reads only hostId and repoId.
  const row = { hostId: 'runtime:a', repoId: 'repo-1', worktreeId: 'wt-1' } as unknown as Worktree
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the mocked feed never touches the client.
  const client = {} as RpcClient

  const olderRead = hostServerWorkspacesQuery.fetch!(
    client,
    HOST_LIST_TARGET,
    { deltas: true },
    { hosts: [host], worktrees: [row] },
    { live: false, previousFromStore: false, hostId: 'desk' }
  )
  recordServerProjectRemoval('runtime:a', 'repo-1')
  await vi.waitFor(() => expect(failRead).not.toBe(undefined))
  // A newer read settles the removal before the older read fails.
  settleServerProjectRemovals({ hosts: [host], rows: [[]], hiddenHostIds: [] }, serverReadMark())
  failRead?.(null)

  expect((await olderRead).worktrees).toEqual([])
})
