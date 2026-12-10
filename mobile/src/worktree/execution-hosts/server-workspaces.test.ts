import { expect, it, vi } from 'vitest'
import type { MobileRelayHost } from '../../../../src/shared/remote-runtime/relay/mobile-relay-hosts-contract'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import { botServerHosts, listedServerWorkspaces, ServerRowSnapshots } from './server-workspaces'
import type { Worktree } from '../workspace-list/workspace-list-types'

vi.mock('react-native', () => ({ Platform: { OS: 'ios' }, AppState: {} }))

const host = (hostId: `runtime:${string}`): MobileRelayHost => ({
  hostId,
  label: hostId,
  health: 'available',
  relay: 'ready'
})

it('drops a retired server’s snapshot, so the server re-added later starts a fresh read', async () => {
  const requestedAfter: { hostId: string; afterSnapshotId: unknown }[] = []
  const sendRequest = vi.fn(async (_method: string, params?: Record<string, unknown>) => {
    const hostId = String(params?.hostId)
    const afterSnapshotId = params?.afterSnapshotId
    requestedAfter.push({ hostId, afterSnapshotId })
    const snapshotId = `snap-${hostId}`
    if (afterSnapshotId === snapshotId) {
      return { ok: true, result: { unchanged: true, snapshotId } }
    }
    return {
      ok: true,
      result: {
        snapshotId,
        worktrees: [{ hostId, worktreeId: `${hostId}-wt`, repoId: 'repo-1' }]
      }
    }
  })
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the snapshot reads only invoke sendRequest on the client.
  const client = { sendRequest } as unknown as RpcClient
  const snapshots = new ServerRowSnapshots(true)

  await snapshots.read(client, [host('runtime:a'), host('runtime:b')])
  // The desktop stops listing runtime:a; runtime:b keeps its snapshot.
  await snapshots.read(client, [host('runtime:b')])
  requestedAfter.length = 0
  await snapshots.read(client, [host('runtime:a'), host('runtime:b')])

  // Servers are read concurrently, so compare in host order.
  requestedAfter.sort((left, right) => left.hostId.localeCompare(right.hostId))
  expect(requestedAfter).toEqual([
    { hostId: 'runtime:a', afterSnapshotId: null },
    { hostId: 'runtime:b', afterSnapshotId: 'snap-runtime:b' }
  ])
})

it('hides a server the restored reply recorded as directly paired until the relay list is read', () => {
  const restored = {
    hosts: [host('runtime:direct'), host('runtime:relayed')],
    worktrees: [],
    hiddenHostIds: ['runtime:direct']
  }
  // Cold launch: the relay list is not read yet, so the restored record decides.
  expect(listedServerWorkspaces(restored, null).hosts.map((h) => h.hostId)).toEqual([
    'runtime:relayed'
  ])
  // Once read, the listing decides: the direct pairing is gone, so the server shows again.
  expect(
    listedServerWorkspaces(restored, [host('runtime:direct'), host('runtime:relayed')]).hosts
  ).toHaveLength(2)
})

it('names the servers it leaves out, so the list opens no section for their projects', () => {
  const reply = { hosts: [host('runtime:direct'), host('runtime:relayed')], worktrees: [] }

  expect(listedServerWorkspaces(reply, [host('runtime:relayed')]).unlistedHostIds).toEqual([
    'runtime:direct'
  ])
  expect(listedServerWorkspaces(reply, reply.hosts)).toBe(reply)
})

it('keeps a directly paired server’s bots and bot homes under the host relaying it, and none of its other rows', () => {
  const row = (hostId: `runtime:${string}`, worktreeId: string, botHome?: true) =>
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the filter reads only hostId and botHome.
    ({ hostId, worktreeId, ...(botHome ? { botHome } : {}) }) as unknown as Worktree
  const reply = {
    hosts: [host('runtime:direct'), host('runtime:relayed')],
    worktrees: [
      row('runtime:direct', 'folder:bot-home', true),
      row('runtime:direct', 'repo::/project'),
      row('runtime:relayed', 'repo::/other')
    ]
  }
  const shown = listedServerWorkspaces(reply, [host('runtime:relayed')])

  expect(shown.hosts.map((h) => h.hostId)).toEqual(['runtime:relayed'])
  expect(botServerHosts(shown).map((h) => h.hostId)).toEqual(['runtime:direct', 'runtime:relayed'])
  expect(shown.worktrees.map((w) => w.worktreeId)).toEqual(['folder:bot-home', 'repo::/other'])
})
