// A row-change server's unchanged rows reach the phone-facing hashes as the same objects, so a notice
// deep-compares and hashes only the rows that changed; desktop stamps still follow the desktop's state.
import type * as NodeUtil from 'node:util'
import { describe, expect, it, vi } from 'vitest'
import { z } from 'zod'
import {
  MOBILE_RELAY_HOST_WORKTREES_METHOD,
  MobileRelayHostWorktreesParamsSchema
} from '../../../../../shared/remote-runtime/relay/mobile-relay-hosts-contract'
import type { WorkspaceSessionState } from '../../../../../shared/workspace-session/workspace-session-state-types'
import type { RpcContext } from '../../core'
import { relayedServer } from '../../../mobile-desktop-relay/relayed-row-delta-server.test-fixture'
import type * as SnapshotIds from '../../workspace-client-views/content-snapshot-id'
import { MOBILE_RELAY_HOSTS_METHODS } from './mobile-relay-hosts'

const counts = vi.hoisted(() => ({ deepCompares: 0, hashes: 0 }))
vi.mock('node:util', async (importOriginal) => {
  const actual = await importOriginal<typeof NodeUtil>()
  return {
    ...actual,
    isDeepStrictEqual: (left: unknown, right: unknown) => {
      counts.deepCompares += 1
      return actual.isDeepStrictEqual(left, right)
    }
  }
})
vi.mock('../../workspace-client-views/content-snapshot-id', async (importOriginal) => {
  const actual = await importOriginal<typeof SnapshotIds>()
  return {
    ...actual,
    contentSnapshotId: (serialized: string) => {
      counts.hashes += 1
      return actual.contentSnapshotId(serialized)
    }
  }
})

const worktreesMethod = MOBILE_RELAY_HOSTS_METHODS.find(
  (entry) => entry.name === MOBILE_RELAY_HOST_WORKTREES_METHOD
)!
const ReplySchema = z.looseObject({ snapshotId: z.string() })

function phoneReads(server: ReturnType<typeof relayedServer>) {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the handler reads only these context fields.
  const ctx = {
    connectionId: 'phone-1',
    clientCapabilities: [],
    mobileRelayHosts: server.catalog
  } as unknown as RpcContext
  return async (afterSnapshotId: string | null) =>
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
}

describe('relayed row identity through the phone-facing hashes', () => {
  it('deep-compares and hashes only the changed row after a notice', async () => {
    const server = relayedServer({ rowChanges: true, rows: 50 })
    const read = phoneReads(server)
    const first = await read(null)

    counts.deepCompares = 0
    counts.hashes = 0
    expect(await read(first.snapshotId)).toEqual({ unchanged: true, snapshotId: first.snapshotId })
    expect(counts).toEqual({ deepCompares: 0, hashes: 0 })

    server.setState(7, 'working')
    const second = await read(first.snapshotId)
    expect(second.rowsFromBase).toHaveLength(50)
    // The changed row and the reply envelope; no unchanged row is compared or hashed.
    expect(counts).toEqual({ deepCompares: 1, hashes: 2 })
  })

  it('keeps a stamped row while its desktop inputs hold, and restamps when they change', async () => {
    let session: WorkspaceSessionState | null = {
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only browser tab activity is read.
      browserTabsByWorktree: { 'repo::/wt-002': [{}] }
    } as unknown as WorkspaceSessionState
    const server = relayedServer({ rowChanges: true, session: () => session })
    const first = await server.read(true)
    expect(first[2]).toMatchObject({ hasHostSidebarActivity: true })
    expect((await server.read(true))[2]).toBe(first[2])

    // The desktop closes that tab; the server's row did not change.
    session = null
    const after = await server.read(true)
    expect(after[2]).not.toHaveProperty('hasHostSidebarActivity')
  })
})
