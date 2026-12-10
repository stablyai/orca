import { expect, it, vi } from 'vitest'
import type { MobileRelayHost } from '../../../../src/shared/remote-runtime/relay/mobile-relay-hosts-contract'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import { listedServerWorkspaces, ServerRowSnapshots } from './server-workspaces'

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

it('normalizes server-relative agent homeHostId on relayed rows across snapshot reads and restored listings', async () => {
  const relayedRow = {
    hostId: 'runtime:orca-ha' as const,
    worktreeId: 'folder:47ce661d',
    repoId: 'folder:47ce661d',
    repo: 'Hermes',
    branch: '',
    displayName: 'Hermes',
    path: '/srv/hermes',
    liveTerminalCount: 0,
    hasAttachedPty: false,
    unread: false,
    isPinned: false,
    linkedPR: null,
    agents: [
      {
        paneKey: 'chat:ff87821d',
        parentPaneKey: null,
        homeWorktreeId: 'folder:47ce661d',
        homeHostId: 'local',
        state: 'done' as const,
        agentType: null,
        prompt: '',
        taskTitle: null,
        displayName: null,
        lastAssistantMessage: null,
        toolName: null,
        toolInput: null,
        interrupted: false,
        stateStartedAt: 0,
        updatedAt: 0
      },
      {
        paneKey: 'tab:other-runtime',
        parentPaneKey: null,
        homeWorktreeId: 'repo::/other',
        homeHostId: 'runtime:other-server',
        state: 'done' as const,
        agentType: null,
        prompt: '',
        taskTitle: null,
        displayName: null,
        lastAssistantMessage: null,
        toolName: null,
        toolInput: null,
        interrupted: false,
        stateStartedAt: 0,
        updatedAt: 0
      }
    ]
  }
  const sendRequest = vi.fn(async () => ({
    ok: true,
    result: { snapshotId: 'snap-1', worktrees: [relayedRow] }
  }))
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the snapshot reads only invoke sendRequest on the client.
  const client = { sendRequest } as unknown as RpcClient
  const snapshots = new ServerRowSnapshots(true)

  const [fetched] = await snapshots.read(client, [host('runtime:orca-ha')])
  expect(fetched?.[0]?.agents).toEqual([
    expect.objectContaining({ paneKey: 'chat:ff87821d', homeHostId: 'runtime:orca-ha' }),
    expect.objectContaining({ paneKey: 'tab:other-runtime', homeHostId: 'runtime:other-server' })
  ])

  const restored = listedServerWorkspaces(
    { hosts: [host('runtime:orca-ha')], worktrees: [relayedRow] },
    [host('runtime:orca-ha')]
  )
  expect(restored.worktrees[0]?.agents).toEqual([
    expect.objectContaining({ paneKey: 'chat:ff87821d', homeHostId: 'runtime:orca-ha' }),
    expect.objectContaining({ paneKey: 'tab:other-runtime', homeHostId: 'runtime:other-server' })
  ])
})
