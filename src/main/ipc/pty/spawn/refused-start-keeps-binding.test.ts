import { join } from 'node:path'
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { makePaneKey } from '#shared/workspace-layout/stable-pane-id'
import { getDefaultWorkspaceSession } from '#shared/orca-profiles/constants'
import { wslDistroHoldMessage } from '#shared/remote-runtime/wsl-hosts/wsl-distro-stopped-hold'
import type { DaemonProvider } from '../../../daemon/providers/lifecycle/daemon-provider-routing'
import {
  disconnectDaemon,
  replaceDaemonProvider
} from '../../../daemon/providers/lifecycle/daemon-provider-state'
import {
  SessionNotFoundError,
  TerminalSessionOwnerUnverifiedError
} from '../../../daemon/protocol/daemon-errors'
import { HistoryReader } from '../../../daemon/history/restoration/history-reader'
import { HistoryManager } from '../../../daemon/history/storage/history-manager'
import {
  closeTestStores,
  createStore,
  readPersistedState,
  testState
} from '../../../persistence/persistence-test-harness'
import type { Store } from '../../../persistence/loading-store/store'
import { setLocalPtyProvider } from '../../../providers/pty/registry'
import type { IPtyProvider, PtySpawnOptions } from '../../../providers/pty/provider-contract'
import { OrcaRuntimeService } from '../../../runtime/orca-runtime'
import {
  noteWslBridgeOffline,
  resetWslBridgeOfflineForTests,
  setWslBridgeOfflineProjectRoots
} from '../../../wsl/host-lifecycle/wsl-bridge-offline'
import { setPtyHostBindings } from '../../../runtime/terminal/pty/pty-host-bindings'
import { disposePtyIpc, installPtyIpc } from '../register-handlers'

type Handler = (event: unknown, args: unknown) => Promise<unknown>

const FOLDER = '\\\\wsl.localhost\\qarun\\home\\u\\in'
const WORKTREE = `r1::${FOLDER}`
const SESSION = `${WORKTREE}@@aaaaaa1`
const LEAF = '11111111-1111-4111-8111-111111111111'
const PANE = makePaneKey('t1', LEAF)
const platform = Object.getOwnPropertyDescriptor(process, 'platform')!

let dir: string
let spawnPane: (sessionId?: string) => Promise<unknown>
let runtime: OrcaRuntimeService
let store: Store

/** The daemon no longer has the terminal; a fresh start fails with `failure`. */
function installHost(failure: Error): void {
  const handlers = new Map<string, Handler>()
  const ipc = {
    handle: (channel: string, handler: Handler) => handlers.set(channel, handler),
    on: () => {},
    removeHandler: () => {},
    removeAllListeners: () => {}
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: registration uses only these four members.
  setPtyHostBindings({ ipc } as unknown as Parameters<typeof setPtyHostBindings>[0])
  const provider = {
    spawn: async (options: PtySpawnOptions) => {
      throw options.attachOnly ? new SessionNotFoundError(options.sessionId ?? '') : failure
    },
    listProcesses: async () => [],
    hasPty: () => false,
    onData: () => () => {},
    onExit: () => () => {},
    onReplay: () => () => {}
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a refused start reaches only these members.
  setLocalPtyProvider(provider as unknown as IPtyProvider)
  installPtyIpc({ runtime, store, getSettings: () => store.getSettings() })
  spawnPane = (sessionId) =>
    handlers.get('pty:spawn')!(undefined, {
      cols: 80,
      rows: 24,
      cwd: FOLDER,
      worktreeId: WORKTREE,
      tabId: 't1',
      leafId: LEAF,
      sessionId,
      env: { ORCA_PANE_KEY: PANE, ORCA_TAB_ID: 't1', ORCA_WORKTREE_ID: WORKTREE }
    })
}

function savedBinding(): string | undefined {
  store.flushOrThrow()
  return readPersistedState().workspaceSession?.terminalLayoutsByTabId.t1?.ptyIdsByLeafId?.[LEAF]
}

async function savedText(): Promise<string | undefined> {
  const id = savedBinding()
  const state = id
    ? await new HistoryReader(join(testState.dir, 'terminal-history')).detectColdRestoreState(id)
    : null
  return state?.status === 'restored' ? state.restoreInfo.snapshotAnsi : undefined
}

describe('a start of a pane whose terminal is gone', () => {
  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), 'orca-refused-start-'))
    testState.dir = join(dir, 'user-data')
    mkdirSync(testState.dir)
    const history = new HistoryManager(join(testState.dir, 'terminal-history'))
    await history.openSession(SESSION, { cwd: FOLDER, cols: 80, rows: 24 })
    await history.checkpoint(SESSION, {
      snapshotAnsi: 'kept text',
      scrollbackAnsi: 'kept text',
      rehydrateSequences: '',
      cwd: FOLDER,
      cols: 80,
      rows: 24,
      scrollbackLines: 1,
      modes: {
        bracketedPaste: false,
        mouseTracking: false,
        applicationCursor: false,
        alternateScreen: false
      }
    })
    Object.defineProperty(process, 'platform', { ...platform, value: 'win32' })
    setWslBridgeOfflineProjectRoots(() => [FOLDER])
    store = createStore()
    store.addRepo({ id: 'r1', path: FOLDER, displayName: 'in', badgeColor: '#000000', addedAt: 1 })
    store.parts.sessionSnapshots.setWorkspaceSession({
      ...getDefaultWorkspaceSession(),
      activeWorktreeId: WORKTREE,
      tabsByWorktree: {
        [WORKTREE]: [
          {
            id: 't1',
            ptyId: SESSION,
            worktreeId: WORKTREE,
            title: 'Terminal',
            customTitle: null,
            color: null,
            sortOrder: 0,
            createdAt: 1
          }
        ]
      },
      terminalLayoutsByTabId: {
        t1: {
          root: { type: 'leaf', leafId: LEAF },
          activeLeafId: LEAF,
          expandedLeafId: null,
          ptyIdsByLeafId: { [LEAF]: SESSION }
        }
      }
    })
    runtime = new OrcaRuntimeService(store)
  })

  afterEach(async () => {
    disposePtyIpc()
    Object.defineProperty(process, 'platform', platform)
    resetWslBridgeOfflineForTests()
    await closeTestStores()
    rmSync(dir, { recursive: true, force: true })
  })

  it('keeps the saved text reachable when the offline project refuses it', async () => {
    noteWslBridgeOffline(true)
    installHost(new Error('unreachable'))

    await expect(spawnPane()).rejects.toThrow('WSL_BRIDGE_OFFLINE')

    expect(await savedText()).toContain('kept text')
  })

  it.each([
    ['ended', [], 'WSL_BRIDGE_OFFLINE'],
    ['may still run', [{ id: SESSION }], 'terminal_pane_owner_unverified']
  ])(
    'keeps the saved text reachable when a terminal it was reattaching %s',
    async (_state, afterwards, message) => {
      noteWslBridgeOffline(true)
      installHost(new Error('unreachable'))
      const spawn = vi
        .fn()
        .mockRejectedValueOnce(new SessionNotFoundError(SESSION))
        .mockRejectedValue(new TerminalSessionOwnerUnverifiedError(SESSION))
      const listProcesses = async () =>
        spawn.mock.calls.length > 1 ? afterwards : [{ id: SESSION }]
      const daemon = { spawn, listProcesses, disconnectOnly: async () => {} }
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a refused attach reaches only these members.
      replaceDaemonProvider(daemon as unknown as DaemonProvider)
      onTestFinished(disconnectDaemon)

      await expect(spawnPane(SESSION)).rejects.toThrow(message)

      expect(spawn).toHaveBeenCalledTimes(2)
      expect(await savedText()).toContain('kept text')
    }
  )

  it('keeps the saved text reachable when Restart is refused offline', async () => {
    noteWslBridgeOffline(true)
    installHost(new Error('unreachable'))
    vi.spyOn(runtime.parts.catalog, 'resolveTerminalWorkspaceLaunchScope').mockResolvedValue({
      id: WORKTREE,
      path: FOLDER,
      connectionId: null,
      repo: store.getRepo('r1') ?? null,
      folderWorkspace: null
    })

    await runtime.parts.layout.applyLayoutCommand({
      type: 'restartPane',
      workspace: WORKTREE,
      tabId: 't1',
      paneKey: PANE
    })
    await expect(
      runtime.parts.restoredPanes.ensureRestoredPaneStarted({
        worktreeId: WORKTREE,
        tabId: 't1',
        leafId: LEAF
      })
    ).rejects.toThrow('WSL_BRIDGE_OFFLINE')

    expect(await savedText()).toContain('kept text')
  })

  it('keeps the saved text reachable when the provider holds a stopped distro', async () => {
    installHost(new Error(wslDistroHoldMessage('qarun', 'stopped')))

    await expect(spawnPane()).rejects.toThrow('terminal_held_wsl_distro_stopped')

    expect(await savedText()).toContain('kept text')
  })

  it('retires the binding once a start ran and failed', async () => {
    installHost(new Error('shell failed'))

    await expect(spawnPane()).rejects.toThrow('shell failed')

    expect(savedBinding()).toBeUndefined()
  })
})
