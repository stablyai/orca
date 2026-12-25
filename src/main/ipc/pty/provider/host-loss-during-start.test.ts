import '../../../daemon/pty-subprocess/testing/mock-descendant-sweep'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { registerDaemonPtyAdapterHarness } from '../../../daemon/providers/testing/daemon-pty-adapter-harness.test-fixture'
import { OrcaRuntimeService } from '../../../runtime/orca-runtime'
import { setupHarness } from '../delivery/pty-window-holder-test-harness'
import type { PtyRuntimeControllerDeps } from '../runtime/controller-deps'
import { createRuntimePtySpawnState } from '../runtime/spawn-state'
import { executePtySpawn } from '../spawn/spawn-execute'
import { bindProviderListeners } from './bind-listeners'
import { getLocalPtyProvider, setLocalPtyProvider } from '../../../providers/pty/registry'
import { clearProviderPtyState } from './state-cleanup'

const PTY_ID = 'restored-session'
const daemon = registerDaemonPtyAdapterHarness('host-loss-during-start-')
const originalProvider = getLocalPtyProvider()
let runtime: OrcaRuntimeService
let exits: () => unknown[]

beforeEach(async () => {
  runtime = new OrcaRuntimeService()
  const { ipc, main, session } = setupHarness([], { runtime })
  ipc.emitFrom(main.webContents, 'pty:rendererDispatcherReady')
  exits = () => main.webContents.sentOn('pty:exit')
  setLocalPtyProvider(daemon.adapter)
  bindProviderListeners(session)
  await daemon.adapter.listProcesses()
})

afterEach(() => {
  clearProviderPtyState(PTY_ID, { exitProven: true })
  setLocalPtyProvider(originalProvider)
})

function resizeAndWaitForRefusal(): Promise<void> {
  return new Promise((resolve) => {
    const stop = daemon.adapter.onExit(() => {
      stop()
      resolve()
    })
    daemon.adapter.resize(PTY_ID, 100, 30)
  })
}

it('starts a restored session whose earlier resize the daemon refused', async () => {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: executePtySpawn reads only these deps on this path.
  const deps = {
    runtime,
    trustedTerminalHandleEnv: new Set<string>()
  } as unknown as PtyRuntimeControllerDeps
  const ctx = createRuntimePtySpawnState(deps, { cols: 80, rows: 24, sessionId: PTY_ID })
  ctx.provider = daemon.adapter
  ctx.spawnOptions = { cols: 80, rows: 24, sessionId: PTY_ID }
  await executePtySpawn(ctx, { sessionId: PTY_ID, paneKey: null }, resizeAndWaitForRefusal)
  expect(ctx.result.id).toBe(PTY_ID)
  expect(daemon.adapter.hasPty(PTY_ID)).toBe(true)
  expect(exits()).toEqual([])
})

it('still reports host loss when no start is pending', async () => {
  await resizeAndWaitForRefusal()
  expect(exits()).toEqual([{ id: PTY_ID, hostId: 'local', code: -1, hostLost: true }])
})
