import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { DELEGATED_MOBILE_DEVICES_RUNTIME_CAPABILITY } from '../../../shared/remote-runtime/pairing/delegated-mobile-device-contract'
import { RUNTIME_PROTOCOL_VERSION } from '../../../shared/remote-runtime/protocol/protocol-version'
import {
  updateEphemeralVmRuntimeStatus,
  upsertEphemeralVmRuntime
} from '../../../shared/remote-runtime/ephemeral-vm-store/ephemeral-vm-runtime-store'
import type { RuntimeEnvironmentStatus } from '../../../shared/remote-runtime/host-status/runtime-host-status'
import type { RuntimeStatus } from '../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import type { WorkspaceSessionState } from '../../../shared/workspace-session/workspace-session-state-types'
import { ephemeralVmHostLifecyclesFor } from '../../ephemeral-vm/recipe-vm-asleep'
import { createRecipeVmRelayLookups } from './asleep-recipe-worktree-rows'
import type { MobileDesktopRelayHosts } from './mobile-desktop-relay-hosts'
import { MobileRelayHostCatalog } from './mobile-relay-host-catalog'
import { describeRelayHostListing } from './mobile-relay-host-descriptions'
import { OnDemandServerWorktreeRows } from './on-demand-server-worktree-rows'

// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: relay health reads only protocol fields.
const LIVE_STATUS_BODY = {
  capabilities: [DELEGATED_MOBILE_DEVICES_RUNTIME_CAPABILITY],
  runtimeProtocolVersion: RUNTIME_PROTOCOL_VERSION,
  minCompatibleRuntimeClientVersion: RUNTIME_PROTOCOL_VERSION,
  runtimeId: 'rt-vm-1'
} as RuntimeStatus

const snapshotStatus = (
  checkedAt: number,
  transport: 'ready' | 'disconnected',
  verification: 'unavailable' | 'verified',
  status: RuntimeStatus | null
): RuntimeEnvironmentStatus => ({
  status: null,
  checkedAt,
  snapshot: {
    environmentId: 'env-vm',
    pairingRevision: 1,
    sequence: 2,
    checkedAt,
    status,
    verification,
    transport
  }
})

const LIVE_ROW = {
  worktreeId: 'vm-repo::/workspace/payments',
  repoId: 'vm-repo',
  repo: 'orca',
  path: '/workspace/payments',
  displayName: 'payments',
  isActive: true,
  hasHostSidebarActivity: true,
  unread: true,
  hasAttachedPty: true,
  linkedPR: { number: 42, state: 'OPEN' },
  status: 'working',
  sidebarStatus: 'working',
  workingMode: 'working',
  agents: [{ paneKey: 'p1', state: 'working' }]
}

const ASLEEP_BASE = {
  worktreeId: LIVE_ROW.worktreeId,
  status: 'inactive',
  isActive: false,
  hasHostSidebarActivity: false,
  unread: false,
  hasAttachedPty: false,
  agents: [],
  recipeEnvironment: { name: 'payments', destroys: true }
}

const ASLEEP_HOST = { health: 'disconnected', vmState: 'suspended', relay: 'unavailable' }

describe('MobileRelayHostCatalog sleeping recipe workspaces', () => {
  it('handles warm sleep, half-open failed probes, cold rebuild + identity caching, tooLarge fallback, waking vmState, and newer live answers', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'orca-asleep-recipe-rows-'))
    try {
      upsertEphemeralVmRuntime(dir, {
        id: 'vm-1',
        recipeId: 'linux-box',
        repoId: 'desktop-repo',
        repoPath: '/Users/dev/orca',
        workspaceId: LIVE_ROW.worktreeId,
        workspaceName: 'payments',
        connectionMode: 'orca-server',
        runtimeEnvironmentId: 'env-vm',
        status: 'running',
        cleanupStatus: 'not_started',
        createdAt: 1000,
        updatedAt: 2000
      })

      let statusEntry: RuntimeEnvironmentStatus | null = {
        status: LIVE_STATUS_BODY,
        checkedAt: 1500
      }
      let callResult: unknown = {
        id: '1',
        ok: true,
        result: { worktrees: [LIVE_ROW] },
        _meta: { runtimeId: 'rt-vm-1' }
      }
      const envs = [
        {
          id: 'env-vm',
          name: 'Linux box',
          source: 'ephemeral-vm' as const,
          pairingRevision: 1,
          runtimeId: 'rt-vm-1'
        }
      ]
      const emptyMaps = { sshTargetLabels: new Map(), sshConnectionStates: new Map() }
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test stub supplies only catalog methods.
      const hosts = {
        list: async () => ({
          ...emptyMaps,
          environments: envs,
          statusByEnvironmentId: statusEntry ? new Map([['env-vm', statusEntry]]) : new Map(),
          ephemeralVmHosts: await ephemeralVmHostLifecyclesFor(dir, envs)
        }),
        call: async () => callResult,
        watchChanges: () => ({ close: () => {}, current: () => false }),
        onStatusChanged: () => () => {},
        onEnvironmentRetired: () => () => {}
      } as unknown as MobileDesktopRelayHosts
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: tab helper reads only unifiedTabs.
      const keptSession = {
        unifiedTabs: { [LIVE_ROW.worktreeId]: [{ id: 't1' }] }
      } as unknown as WorkspaceSessionState
      const lookups = createRecipeVmRelayLookups(dir, () => [
        { id: 'desktop-repo', displayName: 'orca' }
      ])
      const makeCatalog = () =>
        new MobileRelayHostCatalog({
          hosts,
          serverRows: new OnDemandServerWorktreeRows(hosts),
          hostLabelOverrides: () => new Map(),
          getWorkspaceSession: () => keptSession,
          recipeEnvironmentsFor: () =>
            new Map([[LIVE_ROW.worktreeId, { name: 'payments', destroys: true }]]),
          ...lookups
        })

      // 1. Warm cache -> suspend flips host + rows asleep immediately even before status drops.
      const warm = makeCatalog()
      expect((await warm.worktrees('runtime:env-vm')).worktrees?.[0]).toMatchObject({
        status: 'working',
        sidebarStatus: 'working'
      })
      updateEphemeralVmRuntimeStatus(dir, 'vm-1', { status: 'suspended', updatedAt: 3000 })
      expect((await warm.list()).hosts[0]).toMatchObject(ASLEEP_HOST)
      const warmAsleep = (await warm.worktrees('runtime:env-vm')).worktrees?.[0]
      expect(warmAsleep).toMatchObject({ ...ASLEEP_BASE, linkedPR: { number: 42, state: 'OPEN' } })
      expect(warmAsleep).not.toHaveProperty('sidebarStatus')
      expect(warmAsleep).not.toHaveProperty('workingMode')
      expect((await warm.worktrees('runtime:env-vm')).worktrees?.[0]).toBe(warmAsleep)

      // 2. Half-open socket with a failed post-suspend probe stays asleep.
      statusEntry = snapshotStatus(4000, 'ready', 'unavailable', null)
      expect((await warm.list()).hosts[0]).toMatchObject(ASLEEP_HOST)
      expect((await warm.worktrees('runtime:env-vm')).worktrees?.[0]).toBe(warmAsleep)

      // 3. Cold cache (after restart) while suspended or resume_failed rebuilds rows with stable identity.
      statusEntry = null
      for (const status of ['suspended', 'resume_failed'] as const) {
        updateEphemeralVmRuntimeStatus(dir, 'vm-1', { status, updatedAt: 3100 })
        const cold = makeCatalog()
        const first = (await cold.worktrees('runtime:env-vm')).worktrees?.[0]
        expect(first).toMatchObject({
          ...ASLEEP_BASE,
          hostId: 'runtime:env-vm',
          repoId: 'vm-repo',
          repo: 'orca',
          path: '/workspace/payments',
          displayName: 'payments',
          linkedPR: null
        })
        expect((await cold.worktrees('runtime:env-vm')).worktrees?.[0]).toBe(first)
      }

      // 4. Waking vmState maps to legacy-safe 'connecting'; verified post-suspend answer wins; tooLarge stays set.
      expect(
        describeRelayHostListing({
          ...emptyMaps,
          environments: envs,
          statusByEnvironmentId: new Map(),
          ephemeralVmHosts: [{ runtimeEnvironmentId: 'env-vm', status: 'suspended', waking: true }]
        })[0]
      ).toMatchObject({ health: 'connecting', vmState: 'waking', relay: 'unavailable' })

      statusEntry = { status: LIVE_STATUS_BODY, checkedAt: 5000 }
      expect((await warm.list()).hosts[0]).toMatchObject({ health: 'available', relay: 'ready' })
      expect((await makeCatalog().worktrees('runtime:env-vm')).worktrees?.[0]).toMatchObject({
        status: 'working',
        isActive: true
      })
      callResult = {
        id: '1',
        ok: false,
        error: { code: 'reply_too_large', message: 'large' },
        _meta: { runtimeId: 'rt-vm-1' }
      }
      const tooLarge = makeCatalog()
      expect(await tooLarge.worktrees('runtime:env-vm')).toEqual({
        worktrees: null,
        tooLarge: true
      })
      statusEntry = snapshotStatus(5000, 'disconnected', 'verified', LIVE_STATUS_BODY)
      expect(await tooLarge.worktrees('runtime:env-vm')).toMatchObject({
        tooLarge: true,
        worktrees: [
          expect.objectContaining({ worktreeId: LIVE_ROW.worktreeId, status: 'inactive' })
        ]
      })
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
