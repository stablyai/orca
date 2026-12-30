import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  getDaemonRuntimeDir,
  getDaemonRuntimeDirPath
} from '../../../daemon/launch/daemon-launch-paths'
import { clearSilentDaemon, noteSilentDaemonKept } from '../../../daemon/launch/silent-daemon'
import * as launcher from '../../../daemon/launch/daemon-out-of-process-launcher'
import {
  getDaemonPidPath,
  getDaemonSocketPath,
  getDaemonTokenPath
} from '../../../daemon/launch/daemon-spawner'
import { PROTOCOL_VERSION } from '../../../daemon/protocol/daemon-protocol-version'
import { initDaemonPtyProvider } from '../../../daemon/providers/lifecycle/daemon-provider-init'
import { shutdownDaemon } from '../../../daemon/providers/lifecycle/daemon-provider-state'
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
import { attemptStablePaneAttach, reconcilePaneOwner } from './stable-pane-attach'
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

  function hostWithoutTheTerminal(onProbe?: () => void | Promise<void>): void {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the attach-only probe is the only call.
    setLocalPtyProvider({
      spawn: async () => {
        await onProbe?.()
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

  describe('when an older daemon the startup scan missed becomes reachable', () => {
    const servers: DaemonServer[] = []
    const clients: DaemonClient[] = []

    afterEach(async () => {
      vi.restoreAllMocks()
      clearSilentDaemon()
      clients.splice(0).forEach((client) => client.disconnect())
      await shutdownDaemon()
      await Promise.all(servers.splice(0).map((server) => server.shutdown()))
      rmSync(getDaemonRuntimeDirPath(), { recursive: true, force: true })
    })

    const recordLivePid = (protocolVersion: number): void =>
      writeFileSync(
        getDaemonPidPath(getDaemonRuntimeDir(), protocolVersion),
        JSON.stringify({ pid: process.pid })
      )

    async function serveDaemon(protocolVersion: number, launchNonce: string) {
      const dir = getDaemonRuntimeDir()
      const terminal = createRecordingMockSubprocess()
      const server = new DaemonServer({
        protocolVersion,
        socketPath: getDaemonSocketPath(dir, protocolVersion),
        tokenPath: getDaemonTokenPath(dir, protocolVersion),
        pidPath: getDaemonPidPath(dir, protocolVersion),
        launchNonce,
        hostTerminalLedgerDir: join(dir, `terminals-${protocolVersion}`),
        spawnSubprocess: () => terminal,
        ptySpawnHealthCheck: async () => {}
      })
      servers.push(server)
      await server.start()
      return { server, terminal }
    }

    async function serveOlderTerminal(protocolVersion: number, sessionId: string) {
      const { terminal } = await serveDaemon(protocolVersion, `older-${protocolVersion}`)
      recordLivePid(protocolVersion)
      const dir = getDaemonRuntimeDir()
      const client = new DaemonClient({
        protocolVersion,
        socketPath: getDaemonSocketPath(dir, protocolVersion),
        tokenPath: getDaemonTokenPath(dir, protocolVersion)
      })
      clients.push(client)
      await client.ensureConnected()
      await client.request('createOrAttach', { sessionId, cols: 80, rows: 24 })
      return terminal
    }

    async function startCurrentDaemon(): Promise<void> {
      vi.spyOn(launcher, 'createOutOfProcessLauncher').mockReturnValue(async ({ launchNonce }) => {
        const { server } = await serveDaemon(PROTOCOL_VERSION, launchNonce!)
        return { launchNonce, shutdown: () => server.shutdown() }
      })
      await initDaemonPtyProvider()
    }

    function retry(ptyId: string) {
      const owner = { tabId: TAB_ID, leafId: LEAF_ID, ptyId }
      return reconcilePaneOwner<unknown>({
        owner,
        resolveOwner: () => owner,
        attach: async () => {
          const attempt = await attemptStablePaneAttach({
            runtime: undefined,
            provider: getLocalPtyProvider(),
            spawnOptions: { cols: 80, rows: 24 },
            owner
          })
          return 'attached' in attempt ? attempt.attached.result : null
        },
        fresh: async () => 'fresh copy'
      })
    }

    const HOLD = 'terminal_pane_owner_unverified_unasked_daemon'

    // #78367: a fresh start here would run a second copy of a live agent.
    it('reattaches its terminal and starts no copy while another older daemon stays unread', async () => {
      recordLivePid(PROTOCOL_VERSION - 1)
      recordLivePid(PROTOCOL_VERSION - 2)
      await startCurrentDaemon()
      await expect(retry('older-pty')).rejects.toThrow(HOLD)

      await serveOlderTerminal(PROTOCOL_VERSION - 1, 'older-pty')
      await expect(Promise.all([retry('older-pty'), retry('older-pty')])).resolves.toMatchObject([
        { id: 'older-pty', isReattach: true },
        { id: 'older-pty', isReattach: true }
      ])
      await expect(retry('missing-pty')).rejects.toThrow(HOLD)

      rmSync(getDaemonPidPath(getDaemonRuntimeDir(), PROTOCOL_VERSION - 2))
      await expect(retry('missing-pty')).resolves.toBe('fresh copy')
    })

    // Held for good, the pane would ask for a restart that its live terminal doesn't need.
    it('reattaches its terminal when a late start reaches it during the attach, with a silent daemon kept', async () => {
      await serveOlderTerminal(PROTOCOL_VERSION - 1, 'older-pty')
      hostWithoutTheTerminal(async () => {
        await startCurrentDaemon()
        noteSilentDaemonKept({ pid: process.pid, startedAtMs: 1, launchNonce: 'silent' })
      })
      await expect(retry('older-pty')).resolves.toMatchObject({ id: 'older-pty', isReattach: true })
    })

    it('keeps input going to a known older terminal when the new daemon cannot list its own', async () => {
      const known = await serveOlderTerminal(PROTOCOL_VERSION - 1, 'known-pty')
      await startCurrentDaemon()
      await serveOlderTerminal(PROTOCOL_VERSION - 2, 'older-pty')
      const request = DaemonClient.prototype.request
      const listing = vi.spyOn(DaemonClient.prototype, 'request').mockImplementation(function (
        this: DaemonClient,
        type,
        ...rest
      ) {
        return this.protocolVersion === PROTOCOL_VERSION - 2 && type === 'listSessions'
          ? Promise.reject(new Error('listing failed'))
          : request.call(this, type, ...rest)
      })

      await expect(retry('older-pty')).rejects.toThrow(HOLD)
      await getLocalPtyProvider().writeWithSettlement('known-pty', 'after failed rescan')
      await vi.waitFor(() => expect(known.writes).toContain('after failed rescan'))

      listing.mockRestore()
      await expect(retry('older-pty')).resolves.toMatchObject({ isReattach: true })
      await getLocalPtyProvider().writeWithSettlement('known-pty', 'after rescan')
      await vi.waitFor(() => expect(known.writes).toContain('after rescan'))
    })

    it('keeps input going to a known older terminal when the new daemon lists the same id', async () => {
      const known = await serveOlderTerminal(PROTOCOL_VERSION - 1, 'known-pty')
      await startCurrentDaemon()
      await serveOlderTerminal(PROTOCOL_VERSION - 2, 'known-pty')

      await expect(retry('missing-pty')).rejects.toThrow(HOLD)
      await getLocalPtyProvider().writeWithSettlement('known-pty', 'after held retry')
      await vi.waitFor(() => expect(known.writes).toContain('after held retry'))
    })
  })
})
