import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  getDaemonRuntimeDir,
  getDaemonRuntimeDirPath
} from '../../../daemon/launch/daemon-launch-paths'
import * as launcher from '../../../daemon/launch/daemon-out-of-process-launcher'
import {
  getDaemonPidPath,
  getDaemonSocketPath,
  getDaemonTokenPath
} from '../../../daemon/launch/daemon-spawner'
import { PROTOCOL_VERSION } from '../../../daemon/protocol/daemon-protocol-version'
import { initDaemonPtyProvider } from '../../../daemon/providers/lifecycle/daemon-provider-init'
import {
  getDaemonProvider,
  shutdownDaemon
} from '../../../daemon/providers/lifecycle/daemon-provider-state'
import * as legacyAdapters from '../../../daemon/providers/routing/daemon-legacy-adapters'
import { DaemonPtyRouter } from '../../../daemon/providers/routing/daemon-pty-router'
import { DegradedDaemonPtyProvider } from '../../../daemon/providers/routing/degraded-daemon-pty-provider'
import { createRecordingMockSubprocess } from '../../../daemon/providers/testing/daemon-pty-adapter-harness.test-fixture'
import { DaemonServer } from '../../../daemon/server/daemon-server'
import { DaemonClient } from '../../../daemon/transport/client/daemon-client'
import { getDefaultWorkspaceSession } from '../../../../shared/orca-profiles/constants'
import type { WorkspaceSessionState } from '../../../../shared/workspace-session/workspace-session-state-types'
import { SessionNotFoundError } from '../../../daemon/protocol/daemon-errors'
import type { IPtyProvider } from '../../../providers/pty/provider-contract'
import type { Store } from '../../../persistence/loading-store/store'
import { getLocalPtyProvider, setLocalPtyProvider } from '../../../providers/pty/registry'
import { adoptStablePane } from './adopt-stable'
import { attemptStablePaneAttach } from './stable-pane-attach'
import { takeReplacedPaneOwner } from './pane-spawn-operation'
import type { AdoptStablePaneArgs } from '../spawn/spawn-types'

const WORKTREE_ID = 'repo-1::/workspace'
const TAB_ID = 'tab-1'
const LEAF_ID = '11111111-1111-4111-8111-111111111111'
const DEAD_PTY_ID = 'dead-pty'

// One pane whose stored binding names a terminal the host no longer has.
function deadBindingStore(): { store: Store; retired: string[] } {
  const session: WorkspaceSessionState = {
    ...getDefaultWorkspaceSession(),
    tabsByWorktree: {
      [WORKTREE_ID]: [
        {
          id: TAB_ID,
          worktreeId: WORKTREE_ID,
          ptyId: DEAD_PTY_ID,
          title: 'Terminal',
          customTitle: null,
          color: null,
          sortOrder: 0,
          createdAt: 1
        }
      ]
    },
    terminalLayoutsByTabId: {
      [TAB_ID]: {
        root: { type: 'leaf', leafId: LEAF_ID },
        activeLeafId: LEAF_ID,
        expandedLeafId: null,
        ptyIdsByLeafId: { [LEAF_ID]: DEAD_PTY_ID }
      }
    }
  }
  const retired: string[] = []
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: adoption reads the session and retires bindings only.
  const store = {
    getWorkspaceSession: () => session,
    parts: {
      ptyBindings: {
        retirePtyBinding: async (pane: { ptyId: string }) => {
          retired.push(pane.ptyId)
          return true
        }
      }
    }
  } as unknown as Store
  return { store, retired }
}

function adopt(
  store: Store,
  spawnFresh: NonNullable<AdoptStablePaneArgs['spawnFresh']>,
  signal?: AbortSignal
) {
  return adoptStablePane(undefined, store, {
    cols: 80,
    rows: 24,
    worktreeId: WORKTREE_ID,
    tabId: TAB_ID,
    leafId: LEAF_ID,
    keepAbsentBinding: true,
    signal,
    spawnFresh
  })
}

describe('a pane whose terminal the host no longer has', () => {
  const original = getLocalPtyProvider()
  afterEach(() => setLocalPtyProvider(original))

  function hostWithoutTheTerminal(onProbe?: () => void): void {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the attach-only probe is the only call.
    setLocalPtyProvider({
      spawn: async () => {
        onProbe?.()
        throw new SessionNotFoundError(DEAD_PTY_ID)
      }
    } as unknown as IPtyProvider)
  }

  it('keeps the dead binding, which leads to the saved text, when the start is aborted before any spawn', async () => {
    const { store, retired } = deadBindingStore()
    const abort = new AbortController()
    hostWithoutTheTerminal(() => abort.abort())
    let spawned = false
    await expect(
      adopt(
        store,
        async () => {
          spawned = true
          return { id: DEAD_PTY_ID }
        },
        abort.signal
      )
    ).rejects.toThrow('client_disconnected')
    expect(spawned).toBe(false)
    expect(retired).toEqual([])
  })

  it('leaves the dead binding to the spawn that took it', async () => {
    const { store, retired } = deadBindingStore()
    hostWithoutTheTerminal()
    await expect(
      adopt(store, async (operation) => {
        takeReplacedPaneOwner(operation)
        throw new Error('spawn_failed')
      })
    ).rejects.toThrow('spawn_failed')
    expect(retired).toEqual([])
  })

  describe('while a daemon no adapter asked has a pid record', () => {
    afterEach(() => rmSync(getDaemonRuntimeDirPath(), { recursive: true, force: true }))

    function recordDaemon(pid: number): void {
      mkdirSync(getDaemonRuntimeDirPath(), { recursive: true })
      writeFileSync(join(getDaemonRuntimeDirPath(), 'daemon-v55.pid'), JSON.stringify({ pid }))
    }

    // #37909: an older daemon Orca never reconnected still runs the agent; a fresh start duplicates it.
    it('holds the pane while that daemon may still run', async () => {
      const { store, retired } = deadBindingStore()
      hostWithoutTheTerminal()
      recordDaemon(process.pid)
      let spawned = false
      await expect(
        adopt(store, async () => {
          spawned = true
          return { id: DEAD_PTY_ID }
        })
      ).rejects.toThrow('terminal_pane_owner_unverified_unasked_daemon')
      expect(spawned).toBe(false)
      expect(retired).toEqual([])
    })
  })

  describe('rescanning unasked older daemons on Retry', () => {
    async function serveDaemon(
      servers: DaemonServer[],
      protocolVersion: number,
      launchNonce: string,
      spawnSubprocess: () => ReturnType<typeof createRecordingMockSubprocess> = () =>
        createRecordingMockSubprocess()
    ): Promise<void> {
      const dir = getDaemonRuntimeDir()
      const server = new DaemonServer({
        protocolVersion,
        socketPath: getDaemonSocketPath(dir, protocolVersion),
        tokenPath: getDaemonTokenPath(dir, protocolVersion),
        pidPath: getDaemonPidPath(dir, protocolVersion),
        launchNonce,
        hostTerminalLedgerDir: join(dir, `terminals-${protocolVersion}`),
        spawnSubprocess,
        ptySpawnHealthCheck: async () => {}
      })
      servers.push(server)
      await server.start()
    }

    it('holds while unreachable, then rescans, adopts the older daemon, and reattaches without duplicating', async () => {
      const dir = getDaemonRuntimeDir()
      const olderVersion = PROTOCOL_VERSION - 1
      const olderPidPath = getDaemonPidPath(dir, olderVersion)
      const servers: DaemonServer[] = []
      using _launch = vi
        .spyOn(launcher, 'createOutOfProcessLauncher')
        .mockImplementation(() => async ({ launchNonce }) => {
          await serveDaemon(servers, PROTOCOL_VERSION, launchNonce!)
          return { launchNonce, shutdown: () => servers.at(-1)!.shutdown() }
        })
      const olderClient = new DaemonClient({
        protocolVersion: olderVersion,
        socketPath: getDaemonSocketPath(dir, olderVersion),
        tokenPath: getDaemonTokenPath(dir, olderVersion)
      })
      const owner = { tabId: TAB_ID, leafId: LEAF_ID, ptyId: 'live-older-codex' }
      const tryAttach = () =>
        attemptStablePaneAttach({
          runtime: undefined,
          provider: getLocalPtyProvider(),
          spawnOptions: { cols: 80, rows: 24 },
          owner,
          resolveOwner: () => owner
        })
      try {
        await writeFile(olderPidPath, JSON.stringify({ pid: process.pid }))
        await initDaemonPtyProvider()
        expect(getDaemonProvider()).not.toBeInstanceOf(DaemonPtyRouter)

        await expect(tryAttach()).rejects.toThrow('terminal_pane_owner_unverified_unasked_daemon')

        await serveDaemon(servers, olderVersion, 'older-live')
        await olderClient.ensureConnected()
        await olderClient.request('createOrAttach', { sessionId: owner.ptyId, cols: 80, rows: 24 })

        await expect(tryAttach()).resolves.toMatchObject({
          attached: { result: { id: owner.ptyId, isReattach: true }, owner }
        })
        expect(getDaemonProvider()).toBeInstanceOf(DaemonPtyRouter)
        await expect(olderClient.request('listSessions', undefined)).resolves.toMatchObject({
          sessions: [{ sessionId: owner.ptyId, isAlive: true }]
        })
      } finally {
        olderClient.disconnect()
        await rm(olderPidPath, { force: true })
        await shutdownDaemon()
        await Promise.all(servers.map((server) => server.shutdown()))
      }
    })

    it('keeps holding while a second older daemon stays unreachable after adopting a reachable one', async () => {
      const dir = getDaemonRuntimeDir()
      const reachableVersion = PROTOCOL_VERSION - 1
      const unreachableVersion = PROTOCOL_VERSION - 2
      const reachablePidPath = getDaemonPidPath(dir, reachableVersion)
      const unreachablePidPath = getDaemonPidPath(dir, unreachableVersion)
      const servers: DaemonServer[] = []
      using _launch = vi
        .spyOn(launcher, 'createOutOfProcessLauncher')
        .mockImplementation(() => async ({ launchNonce }) => {
          await serveDaemon(servers, PROTOCOL_VERSION, launchNonce!)
          return { launchNonce, shutdown: () => servers.at(-1)!.shutdown() }
        })
      const reachableClient = new DaemonClient({
        protocolVersion: reachableVersion,
        socketPath: getDaemonSocketPath(dir, reachableVersion),
        tokenPath: getDaemonTokenPath(dir, reachableVersion)
      })
      const owner = { tabId: TAB_ID, leafId: LEAF_ID, ptyId: 'missing-pane-pty' }
      const tryAttach = () =>
        attemptStablePaneAttach({
          runtime: undefined,
          provider: getLocalPtyProvider(),
          spawnOptions: { cols: 80, rows: 24 },
          owner
        })
      try {
        await initDaemonPtyProvider()
        await writeFile(reachablePidPath, JSON.stringify({ pid: process.pid }))
        await writeFile(unreachablePidPath, JSON.stringify({ pid: process.pid }))
        await serveDaemon(servers, reachableVersion, 'older-other-session')
        await reachableClient.ensureConnected()
        await reachableClient.request('createOrAttach', {
          sessionId: 'unrelated-older-session',
          cols: 80,
          rows: 24
        })

        await expect(tryAttach()).rejects.toThrow('terminal_pane_owner_unverified_unasked_daemon')
        expect(getDaemonProvider()).toBeInstanceOf(DaemonPtyRouter)

        await rm(unreachablePidPath, { force: true })
        await expect(tryAttach()).resolves.toEqual({ absent: true })
      } finally {
        reachableClient.disconnect()
        await rm(reachablePidPath, { force: true })
        await rm(unreachablePidPath, { force: true })
        await shutdownDaemon()
        await Promise.all(servers.map((server) => server.shutdown()))
      }
    })

    it('adopts a newly reachable older daemon into DegradedDaemonPtyProvider on Retry', async () => {
      const dir = getDaemonRuntimeDir()
      const v1 = PROTOCOL_VERSION - 1
      const v2 = PROTOCOL_VERSION - 2
      const v2PidPath = getDaemonPidPath(dir, v2)
      const servers: DaemonServer[] = []
      using _launch = vi.spyOn(launcher, 'createOutOfProcessLauncher').mockReturnValue(async () => {
        throw new Error('protocol-mismatch')
      })
      const v2Client = new DaemonClient({
        protocolVersion: v2,
        socketPath: getDaemonSocketPath(dir, v2),
        tokenPath: getDaemonTokenPath(dir, v2)
      })
      const owner = { tabId: TAB_ID, leafId: LEAF_ID, ptyId: 'degraded-older-pty' }
      try {
        await serveDaemon(servers, v1, 'older-v1')
        await initDaemonPtyProvider(undefined, { onOnlyOlderDaemonsAdopted: () => {} })
        expect(getDaemonProvider()).toBeInstanceOf(DegradedDaemonPtyProvider)

        await serveDaemon(servers, v2, 'older-v2')
        await writeFile(v2PidPath, JSON.stringify({ pid: process.pid }))
        await v2Client.ensureConnected()
        await v2Client.request('createOrAttach', { sessionId: owner.ptyId, cols: 80, rows: 24 })

        await expect(
          attemptStablePaneAttach({
            runtime: undefined,
            provider: getLocalPtyProvider(),
            spawnOptions: { cols: 80, rows: 24 },
            owner,
            resolveOwner: () => owner
          })
        ).resolves.toMatchObject({
          attached: { result: { id: owner.ptyId, isReattach: true }, owner }
        })
      } finally {
        v2Client.disconnect()
        await rm(v2PidPath, { force: true })
        await shutdownDaemon()
        await Promise.all(servers.map((server) => server.shutdown()))
      }
    })

    it('preserves established legacy routes when a newly rescanned daemon fails session listing', async () => {
      const dir = getDaemonRuntimeDir()
      const liveOlderVersion = PROTOCOL_VERSION - 1
      const failingOlderVersion = PROTOCOL_VERSION - 2
      const liveOlderPidPath = getDaemonPidPath(dir, liveOlderVersion)
      const failingOlderPidPath = getDaemonPidPath(dir, failingOlderVersion)
      const servers: DaemonServer[] = []
      const liveOlderResizes: { cols: number; rows: number }[] = []
      const liveOlderSubprocess = createRecordingMockSubprocess()
      liveOlderSubprocess.resize = (cols, rows) => {
        liveOlderResizes.push({ cols, rows })
      }
      using _launch = vi
        .spyOn(launcher, 'createOutOfProcessLauncher')
        .mockImplementation(() => async ({ launchNonce }) => {
          await serveDaemon(servers, PROTOCOL_VERSION, launchNonce!)
          return { launchNonce, shutdown: () => servers.at(-1)!.shutdown() }
        })
      const liveOlderClient = new DaemonClient({
        protocolVersion: liveOlderVersion,
        socketPath: getDaemonSocketPath(dir, liveOlderVersion),
        tokenPath: getDaemonTokenPath(dir, liveOlderVersion)
      })
      const failingOlderClient = new DaemonClient({
        protocolVersion: failingOlderVersion,
        socketPath: getDaemonSocketPath(dir, failingOlderVersion),
        tokenPath: getDaemonTokenPath(dir, failingOlderVersion)
      })
      const liveOlderOwner = { tabId: TAB_ID, leafId: LEAF_ID, ptyId: 'live-older-pty' }
      const failingOlderOwner = { tabId: TAB_ID, leafId: LEAF_ID, ptyId: 'failing-older-pty' }
      const tryAttach = (owner: { tabId: string; leafId: string; ptyId: string }) =>
        attemptStablePaneAttach({
          runtime: undefined,
          provider: getLocalPtyProvider(),
          spawnOptions: { cols: 80, rows: 24 },
          owner,
          resolveOwner: () => owner
        })
      try {
        await serveDaemon(servers, liveOlderVersion, 'older-live', () => liveOlderSubprocess)
        await liveOlderClient.ensureConnected()
        await liveOlderClient.request('createOrAttach', {
          sessionId: liveOlderOwner.ptyId,
          cols: 80,
          rows: 24
        })
        await initDaemonPtyProvider()
        const initialRouter = getDaemonProvider()
        if (!(initialRouter instanceof DaemonPtyRouter)) {
          throw new Error('expected DaemonPtyRouter')
        }
        await expect(tryAttach(liveOlderOwner)).resolves.toMatchObject({
          attached: { result: { id: liveOlderOwner.ptyId, isReattach: true } }
        })

        const currentWriteSpy = vi.spyOn(initialRouter.getCurrentAdapter(), 'write')
        const currentWriteSettlementSpy = vi.spyOn(
          initialRouter.getCurrentAdapter(),
          'writeWithSettlement'
        )
        const currentResizeSpy = vi.spyOn(initialRouter.getCurrentAdapter(), 'resize')
        const disconnectedProtocols: number[] = []
        const originalCreateLegacy = legacyAdapters.createLegacyDaemonAdapters
        using _createLegacy = vi
          .spyOn(legacyAdapters, 'createLegacyDaemonAdapters')
          .mockImplementation(async (...args) => {
            const created = await originalCreateLegacy(...args)
            for (const adapter of created) {
              const originalDisconnect = adapter.disconnectOnly
              vi.spyOn(adapter, 'disconnectOnly').mockImplementation(async () => {
                disconnectedProtocols.push(adapter.protocolVersion)
                return await originalDisconnect()
              })
            }
            return created
          })

        await serveDaemon(servers, failingOlderVersion, 'older-failing')
        await writeFile(failingOlderPidPath, JSON.stringify({ pid: process.pid }))
        await failingOlderClient.ensureConnected()
        await failingOlderClient.request('createOrAttach', {
          sessionId: failingOlderOwner.ptyId,
          cols: 80,
          rows: 24
        })

        let failListing = true
        const originalRequest = DaemonClient.prototype.request
        using _request = vi.spyOn(DaemonClient.prototype, 'request').mockImplementation(function (
          this: DaemonClient,
          type,
          payload,
          timeoutMs,
          signal
        ) {
          if (
            failListing &&
            this.protocolVersion === failingOlderVersion &&
            type === 'listSessions'
          ) {
            return Promise.reject(new Error('older daemon listSessions failed'))
          }
          return originalRequest.call(this, type, payload, timeoutMs, signal)
        })

        await expect(tryAttach(failingOlderOwner)).rejects.toThrow(
          'terminal_pane_owner_unverified_unasked_daemon'
        )
        expect(getDaemonProvider()).toBe(initialRouter)
        expect(disconnectedProtocols).toContain(failingOlderVersion)

        const providerAfterFailedRescan = getLocalPtyProvider()
        expect(providerAfterFailedRescan.hasPty?.(liveOlderOwner.ptyId)).toBe(true)
        expect(initialRouter.supportsFencedTermination(liveOlderOwner.ptyId)).toBe(true)
        await providerAfterFailedRescan.writeWithSettlement(
          liveOlderOwner.ptyId,
          'input-after-incomplete-rescan'
        )
        providerAfterFailedRescan.resize(liveOlderOwner.ptyId, 120, 40)
        await vi.waitFor(() => {
          expect(liveOlderSubprocess.writes).toContain('input-after-incomplete-rescan')
          expect(liveOlderResizes).toContainEqual({ cols: 120, rows: 40 })
        })
        expect(currentWriteSpy).not.toHaveBeenCalled()
        expect(currentWriteSettlementSpy).not.toHaveBeenCalled()
        expect(currentResizeSpy).not.toHaveBeenCalled()

        failListing = false
        await expect(tryAttach(failingOlderOwner)).resolves.toMatchObject({
          attached: { result: { id: failingOlderOwner.ptyId, isReattach: true } }
        })
        await getLocalPtyProvider().writeWithSettlement(
          liveOlderOwner.ptyId,
          'input-after-recovered-rescan'
        )
        await vi.waitFor(() => {
          expect(liveOlderSubprocess.writes).toContain('input-after-recovered-rescan')
        })
      } finally {
        liveOlderClient.disconnect()
        failingOlderClient.disconnect()
        await rm(liveOlderPidPath, { force: true })
        await rm(failingOlderPidPath, { force: true })
        await shutdownDaemon()
        await Promise.all(servers.map((server) => server.shutdown()))
      }
    })

    it('retires an empty legacy daemon after a transient startup listing failure, while deferring tentative rescan retirement until installed', async () => {
      const dir = getDaemonRuntimeDir()
      const emptyOlderVersion = PROTOCOL_VERSION - 1
      const failingOlderVersion = PROTOCOL_VERSION - 2
      const emptyOlderPidPath = getDaemonPidPath(dir, emptyOlderVersion)
      const failingOlderPidPath = getDaemonPidPath(dir, failingOlderVersion)
      const servers: DaemonServer[] = []
      using _launch = vi
        .spyOn(launcher, 'createOutOfProcessLauncher')
        .mockImplementation(() => async ({ launchNonce }) => {
          await serveDaemon(servers, PROTOCOL_VERSION, launchNonce!)
          return { launchNonce, shutdown: () => servers.at(-1)!.shutdown() }
        })
      const failingOlderClient = new DaemonClient({
        protocolVersion: failingOlderVersion,
        socketPath: getDaemonSocketPath(dir, failingOlderVersion),
        tokenPath: getDaemonTokenPath(dir, failingOlderVersion)
      })
      const failingOlderOwner = { tabId: TAB_ID, leafId: LEAF_ID, ptyId: 'failing-older-pty' }
      const tryAttach = () =>
        attemptStablePaneAttach({
          runtime: undefined,
          provider: getLocalPtyProvider(),
          spawnOptions: { cols: 80, rows: 24 },
          owner: failingOlderOwner,
          resolveOwner: () => failingOlderOwner
        })
      try {
        const retirementRequests: number[] = []
        const originalCreateLegacy = legacyAdapters.createLegacyDaemonAdapters
        using _createLegacy = vi
          .spyOn(legacyAdapters, 'createLegacyDaemonAdapters')
          .mockImplementation(async (...args) => {
            const created = await originalCreateLegacy(...args)
            for (const adapter of created) {
              const originalRetire = adapter.requestIdleRetirement
              vi.spyOn(adapter, 'requestIdleRetirement').mockImplementation(
                async (...retireArgs) => {
                  retirementRequests.push(adapter.protocolVersion)
                  return await originalRetire(...retireArgs)
                }
              )
            }
            return created
          })

        // Startup: transient listing failure on one legacy daemon must still retire another empty legacy daemon.
        await serveDaemon(servers, emptyOlderVersion, 'startup-older-empty')
        await serveDaemon(servers, failingOlderVersion, 'startup-older-live')
        await failingOlderClient.ensureConnected()
        await failingOlderClient.request('createOrAttach', {
          sessionId: failingOlderOwner.ptyId,
          cols: 80,
          rows: 24
        })
        let failStartupListingOnce = true
        const originalRequest = DaemonClient.prototype.request
        using _startupRequest = vi
          .spyOn(DaemonClient.prototype, 'request')
          .mockImplementation(function (this: DaemonClient, type, payload, timeoutMs, signal) {
            if (
              failStartupListingOnce &&
              this.protocolVersion === failingOlderVersion &&
              type === 'listSessions'
            ) {
              failStartupListingOnce = false
              return Promise.reject(new Error('transient startup listSessions failure'))
            }
            return originalRequest.call(this, type, payload, timeoutMs, signal)
          })

        await initDaemonPtyProvider()
        const startupRouter = getDaemonProvider()
        if (!(startupRouter instanceof DaemonPtyRouter)) {
          throw new Error('expected DaemonPtyRouter')
        }
        if (process.platform !== 'win32') {
          await vi.waitFor(() => {
            expect(retirementRequests).toContain(emptyOlderVersion)
            expect(startupRouter.getLegacyAdapters().map((a) => a.protocolVersion)).toEqual([
              failingOlderVersion
            ])
          })
        }

        // Tentative rescan: incomplete discovery must not trigger retirement checks until installed.
        await shutdownDaemon()
        await Promise.all(servers.splice(0).map((server) => server.shutdown()))
        failingOlderClient.disconnect()
        await rm(emptyOlderPidPath, { force: true })
        await rm(failingOlderPidPath, { force: true })
        retirementRequests.length = 0

        await initDaemonPtyProvider()
        await serveDaemon(servers, emptyOlderVersion, 'rescan-older-empty')
        await writeFile(emptyOlderPidPath, JSON.stringify({ pid: process.pid }))
        await serveDaemon(servers, failingOlderVersion, 'rescan-older-failing')
        await writeFile(failingOlderPidPath, JSON.stringify({ pid: process.pid }))
        await failingOlderClient.ensureConnected()
        await failingOlderClient.request('createOrAttach', {
          sessionId: failingOlderOwner.ptyId,
          cols: 80,
          rows: 24
        })

        let failRescanListing = true
        using _rescanRequest = vi
          .spyOn(DaemonClient.prototype, 'request')
          .mockImplementation(function (this: DaemonClient, type, payload, timeoutMs, signal) {
            if (
              failRescanListing &&
              this.protocolVersion === failingOlderVersion &&
              type === 'listSessions'
            ) {
              return Promise.reject(new Error('older daemon listSessions failed'))
            }
            return originalRequest.call(this, type, payload, timeoutMs, signal)
          })

        await expect(tryAttach()).rejects.toThrow('terminal_pane_owner_unverified_unasked_daemon')
        expect(retirementRequests).toEqual([])

        // Re-serve empty older daemon (disconnected during aborted rescan cleanup) and retry with healthy listing.
        await serveDaemon(servers, emptyOlderVersion, 'rescan-older-empty-2')
        await writeFile(emptyOlderPidPath, JSON.stringify({ pid: process.pid }))
        failRescanListing = false
        await expect(tryAttach()).resolves.toMatchObject({
          attached: { result: { id: failingOlderOwner.ptyId, isReattach: true } }
        })
        const rescannedRouter = getDaemonProvider()
        if (!(rescannedRouter instanceof DaemonPtyRouter)) {
          throw new Error('expected DaemonPtyRouter after rescan')
        }
        if (process.platform !== 'win32') {
          await vi.waitFor(() => {
            expect(retirementRequests).toContain(emptyOlderVersion)
            expect(rescannedRouter.getLegacyAdapters().map((a) => a.protocolVersion)).toEqual([
              failingOlderVersion
            ])
          })
        }
      } finally {
        failingOlderClient.disconnect()
        await rm(emptyOlderPidPath, { force: true })
        await rm(failingOlderPidPath, { force: true })
        await shutdownDaemon()
        await Promise.all(servers.map((server) => server.shutdown()))
      }
    })
  })
})
