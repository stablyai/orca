import { describe, expect, it, vi } from 'vitest'
import { z } from 'zod'
import {
  MOBILE_RELAY_HOST_WORKTREES_METHOD,
  MobileRelayHostWorktreesParamsSchema
} from '../../../../../shared/remote-runtime/relay/mobile-relay-hosts-contract'
import { RUNTIME_PROTOCOL_VERSION } from '../../../../../shared/remote-runtime/protocol/protocol-version'
import type { RuntimeEnvironmentStatus } from '../../../../../shared/remote-runtime/host-status/runtime-host-status'
import type { RpcContext } from '../../core'
import type {
  MobileDesktopRelayHosts,
  MobileDesktopRelayListing
} from '../../../mobile-desktop-relay/mobile-desktop-relay-hosts'
import { MobileRelayHostCatalog } from '../../../mobile-desktop-relay/mobile-relay-host-catalog'
import { OnDemandServerWorktreeRows } from '../../../mobile-desktop-relay/on-demand-server-worktree-rows'
import type * as SnapshotIds from '../../workspace-client-views/content-snapshot-id'
import { MOBILE_RELAY_HOSTS_METHODS } from './mobile-relay-hosts'

const rowHashes = vi.hoisted(() => ({ count: 0 }))
vi.mock('../../workspace-client-views/content-snapshot-id', async (importOriginal) => {
  const actual = await importOriginal<typeof SnapshotIds>()
  return {
    ...actual,
    contentSnapshotId: (serialized: string) => {
      rowHashes.count += 1
      return actual.contentSnapshotId(serialized)
    }
  }
})

const worktreesMethod = MOBILE_RELAY_HOSTS_METHODS.find(
  (entry) => entry.name === MOBILE_RELAY_HOST_WORKTREES_METHOD
)!

const WORKTREES = 7_500

const ReplySchema = z.looseObject({
  snapshotId: z.string(),
  rowsFromBase: z.array(z.unknown()).optional(),
  worktrees: z.array(z.unknown()).optional()
})
const PlainReplySchema = z.object({ worktrees: z.array(z.looseObject({})) })

type ServerRow = Record<string, unknown>

function lastOutputAt(row: ServerRow): number {
  return typeof row.lastOutputAt === 'number' ? row.lastOutputAt : -1
}

function serverRow(index: number, agentState = 'idle'): ServerRow {
  return {
    worktreeId: `repo-1::/srv/wt-${index}`,
    repoId: 'repo-1',
    path: `/srv/wt-${index}`,
    branch: `feature-${index}`,
    // Every third row another desktop created, so the desktop stamps it with its own view.
    ...(index % 3 === 0
      ? { creatorProvenance: { kind: 'paired-device', deviceId: 'other-desktop' } }
      : {}),
    agents: [{ id: `agent-${index}`, state: agentState }]
  }
}

function relayedServer() {
  let rows = Array.from({ length: WORKTREES }, (_, index) => serverRow(index))
  // The server ranks its rows by exact last output, as its one-shot worktree.ps reply does.
  const ranked = (): ServerRow[] =>
    [...rows].sort((left, right) => lastOutputAt(right) - lastOutputAt(left))
  const listing: MobileDesktopRelayListing = {
    environments: [
      {
        id: 'env-1',
        name: 'Build box',
        pairingRevision: 1,
        runtimeId: 'rt-1',
        pairedDeviceId: 'this-desktop'
      }
    ],
    statusByEnvironmentId: new Map([
      [
        'env-1',
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: health reads only the protocol fields.
        {
          status: {
            capabilities: [],
            runtimeProtocolVersion: RUNTIME_PROTOCOL_VERSION,
            minCompatibleRuntimeClientVersion: RUNTIME_PROTOCOL_VERSION
          },
          checkedAt: 1
        } as unknown as RuntimeEnvironmentStatus
      ]
    ]),
    sshTargetLabels: new Map(),
    sshConnectionStates: new Map()
  }
  const call = vi.fn(async () => ({
    id: 'call',
    ok: true as const,
    // Each server reply is freshly parsed, so no row keeps its object across fetches.
    result: { worktrees: JSON.parse(JSON.stringify(ranked())) },
    _meta: { runtimeId: 'rt-1' }
  }))
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the on-demand rows read only list and call.
  const hosts = { list: () => listing, call } as unknown as MobileDesktopRelayHosts
  const catalog = new MobileRelayHostCatalog({
    hosts,
    serverRows: new OnDemandServerWorktreeRows(hosts),
    hostLabelOverrides: () => new Map(),
    // The desktop has a browser tab open in row 1, so that row is stamped as active too.
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only browser tab activity is read.
    getWorkspaceSession: () => ({ browserTabsByWorktree: { 'repo-1::/srv/wt-1': [{}] } }) as never
  })
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the handler reads only these context fields.
  const ctx = {
    connectionId: 'phone-1',
    clientCapabilities: [],
    mobileRelayHosts: catalog
  } as unknown as RpcContext
  const read = async (afterSnapshotId: string | null) =>
    ReplySchema.parse(
      await worktreesMethod.handler(
        MobileRelayHostWorktreesParamsSchema.parse({
          hostId: 'runtime:env-1',
          afterSnapshotId,
          acceptRowDelta: true
        }),
        ctx
      )
    )
  // An older phone sends only the host id.
  const readPlain = async () =>
    PlainReplySchema.parse(
      await worktreesMethod.handler(
        MobileRelayHostWorktreesParamsSchema.parse({ hostId: 'runtime:env-1' }),
        ctx
      )
    )
  const changeOneRow = (index: number) => {
    rows = rows.map((row, at) => (at === index ? serverRow(index, 'working') : row))
  }
  const printOutput = (index: number, at: number, preview: string) => {
    rows = rows.map((row, rowIndex) =>
      rowIndex === index ? { ...row, lastOutputAt: at, preview } : row
    )
  }
  return { read, readPlain, changeOneRow, printOutput, call }
}

describe('mobileRelay.hosts.worktrees row hashing', () => {
  it('hashes only the changed row when a phone re-reads after one row changed', async () => {
    const { read, changeOneRow, call } = relayedServer()
    const first = await read(null)
    expect(first.worktrees).toHaveLength(WORKTREES)
    expect(first.worktrees?.[0]).toMatchObject({ desktopOtherClient: true })
    expect(first.worktrees?.[1]).toMatchObject({ hasHostSidebarActivity: true })

    changeOneRow(42)
    rowHashes.count = 0
    const second = await read(first.snapshotId)

    expect(call).toHaveBeenCalledTimes(2)
    // One changed row plus the reply envelope, not one per worktree.
    expect(rowHashes.count).toBe(2)
    const sent = second.rowsFromBase?.filter((entry) => typeof entry !== 'number')
    expect(sent).toEqual([expect.objectContaining({ worktreeId: 'repo-1::/srv/wt-42' })])
  })

  it('still answers unchanged when nothing changed, and sends a changed stamped row', async () => {
    const { read, changeOneRow } = relayedServer()
    const first = await read(null)
    rowHashes.count = 0
    expect(await read(first.snapshotId)).toEqual({ unchanged: true, snapshotId: first.snapshotId })
    expect(rowHashes.count).toBe(0)

    // Row 3 carries the other-client stamp, so its object is rebuilt for the desktop's view.
    changeOneRow(3)
    const second = await read(first.snapshotId)
    const sent = second.rowsFromBase?.filter((entry) => typeof entry !== 'number')
    expect(sent).toEqual([
      expect.objectContaining({
        worktreeId: 'repo-1::/srv/wt-3',
        agents: [{ id: 'agent-3', state: 'working' }]
      })
    ])
  })

  // Guards the relayed-row coarsening: a server terminal printing must not move the phone's snapshot every poll.
  it('answers unchanged while server terminals print inside one activity bucket', async () => {
    const { read, printOutput } = relayedServer()
    printOutput(5, 600_001, 'first tail')
    printOutput(9, 600_002, 'other tail')
    const first = await read(null)
    expect(first.worktrees?.slice(0, 2)).toEqual([
      expect.objectContaining({
        worktreeId: 'repo-1::/srv/wt-5',
        lastOutputAt: 600_000,
        preview: ''
      }),
      expect.objectContaining({
        worktreeId: 'repo-1::/srv/wt-9',
        lastOutputAt: 600_000,
        preview: ''
      })
    ])

    // Both print again, and the server now ranks row 5 above row 9.
    printOutput(5, 620_000, 'newer tail')
    printOutput(9, 610_000, 'newer other tail')
    expect(await read(first.snapshotId)).toEqual({ unchanged: true, snapshotId: first.snapshotId })

    // Crossing into the next bucket is a real change, sent as that one row.
    printOutput(9, 630_005, 'latest tail')
    const crossed = await read(first.snapshotId)
    expect(crossed.rowsFromBase?.filter((entry) => typeof entry !== 'number')).toEqual([
      expect.objectContaining({
        worktreeId: 'repo-1::/srv/wt-9',
        lastOutputAt: 630_000,
        preview: ''
      })
    ])
  })

  it('keeps exact activity for a phone that sends no snapshot fields', async () => {
    const { readPlain, printOutput } = relayedServer()
    printOutput(5, 600_001, 'first tail')
    expect((await readPlain()).worktrees[0]).toMatchObject({
      worktreeId: 'repo-1::/srv/wt-5',
      lastOutputAt: 600_001,
      preview: 'first tail'
    })
  })
})
