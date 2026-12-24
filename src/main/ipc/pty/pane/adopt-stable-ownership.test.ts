import type { IPty } from 'node-pty'
import { setImmediate } from 'node:timers/promises'
import { expect, it } from 'vitest'
import { getDefaultWorkspaceSession } from '../../../../shared/orca-profiles/constants'
import { DaemonPtyAdapter } from '../../../daemon/providers/adapter/daemon-pty-adapter'
import {
  runCoalescedDaemonRestart,
  settledDaemonRestart
} from '../../../daemon/providers/lifecycle/daemon-restart-state'
import type { Store } from '../../../persistence/loading-store/store'
import { ptyProcesses } from '../../../providers/local-pty/local-pty-provider-state'
import { LocalPtyProvider } from '../../../providers/local-pty/local-pty-provider'
import { withBoundPane } from '../../../runtime/terminal/layout/bind-first-pane.test-fixture'
import { deletePtyOwnership } from '../../../providers/pty/ownership-state'
import { getLocalPtyProvider, setLocalPtyProvider } from '../../../providers/pty/registry'
import { clearProviderPtyState } from '../provider/state-cleanup'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host/execution-host'
import { workspaceIdentityOf } from '../../../../shared/window-ownership/window-claims'
import { WindowOwnershipService } from '../../../runtime/window-ownership/window-ownership'
import { keepAbsentPaneBindingForSwap } from './absent-pane-owner'
import { FakeWindow, fakeInvokeEvent } from '../delivery/pty-window-holder-test-harness'
import { PtyWindowHolderRegistry } from '../delivery/pty-window-holder'
import { mayAttachPty } from '../ipc/attach-pane'
import { setPtyHostBindings } from '../pty-host-bindings'
import { adoptStablePane } from './adopt-stable'
import {
  paneSpawnReservationsByOwnerKey,
  reservePaneSpawn,
  resolvePaneSpawnReservation
} from './spawn-reservation'
import { resolveEarlyPaneSpawnReservationKey } from './spawn-pane-coordinates'
import { runPtyIpcSpawn } from '../ipc/spawn-run'
import type { AdoptStablePaneArgs, PtySpawnIpcDeps } from '../ipc/spawn-types'

it('does not return a joined snapshot after the sender loses the terminal', async () => {
  const request = {
    tabId: 'tab-1',
    leafId: '11111111-1111-4111-8111-111111111111',
    sessionId: 'owned',
    attachOnlyView: true,
    cols: 80,
    rows: 24
  }
  const key = resolveEarlyPaneSpawnReservationKey(request)!
  const pending = reservePaneSpawn(key)
  const joined = Promise.withResolvers<void>()
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a reservation join never prepares a provider spawn.
  const deps = {
    getLocalPtyStartupPromise: () => undefined,
    resolvePtySpawnStartupCwd: () => undefined,
    adoptStablePane: (args: AdoptStablePaneArgs) => {
      joined.resolve()
      return adoptStablePane(undefined, undefined, args)
    }
  } as unknown as PtySpawnIpcDeps
  let held = true
  const result = runPtyIpcSpawn(deps, request, undefined, (id) => held && id === 'owned')
  await Promise.race([joined.promise, result])
  held = false
  resolvePaneSpawnReservation(key, pending, { id: 'owned', snapshot: 'private' })
  await expect(result).rejects.toThrow('terminal_pane_owner_changed')
})

const pane = {
  worktreeId: 'folder:f-1',
  tabId: 'tab-1',
  leafId: '11111111-1111-4111-8111-111111111111'
}

it('refuses a replacement whose sender lost ownership while waiting for the pane', async () => {
  const key = resolveEarlyPaneSpawnReservationKey(pane)!
  const pending = reservePaneSpawn(key)
  const live = new Set(['owned'])
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a refused replacement never reaches provider preparation.
  const deps = {
    stopReplacedPty: async (id: string) => {
      live.delete(id)
    }
  } as unknown as PtySpawnIpcDeps
  let held = true
  const result = runPtyIpcSpawn(
    deps,
    { ...pane, cols: 80, rows: 24, replacesPtyId: 'owned' },
    undefined,
    () => held
  )
  held = false
  resolvePaneSpawnReservation(key, pending, { id: 'owned' })
  await expect(result).rejects.toThrow('terminal_pane_owner_changed')
  expect(live.has('owned')).toBe(true)
})

it('returns a proven absent PTY to its saved tab owner while the durable swap is pending', () => {
  const main = new FakeWindow()
  const second = new FakeWindow()
  const ownership = new WindowOwnershipService()
  const holders = new PtyWindowHolderRegistry(main.asDelivery())
  holders.registerWindow(second.asDelivery())
  setPtyHostBindings({
    windowKeyOfSender: (sender) => (sender.id === second.webContents.id ? 'second' : 'main')
  })
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: supply only the saved session and its window ownership lookup.
  const deps = {
    ptyWindowHolders: holders,
    store: {
      getWorkspaceSession: () => ({
        tabsByWorktree: { [pane.worktreeId]: [{ id: pane.tabId, worktreeId: pane.worktreeId }] },
        terminalLayoutsByTabId: { [pane.tabId]: { ptyIdsByLeafId: { [pane.leafId]: 'saved' } } }
      })
    },
    runtime: {
      onPtyExit: () => {},
      windowOwnership: {
        hasPtyBinding: ownership.hasPtyBinding,
        unbindPty: ownership.unbindPty,
        groups: { ownerOfTab: (_ws: string, id: string) => (id === pane.tabId ? 'second' : 'main') }
      }
    }
  } as unknown as PtySpawnIpcDeps
  const allowed = (win: FakeWindow, id: string) =>
    mayAttachPty(deps, fakeInvokeEvent(win.webContents), id, pane)
  try {
    expect(allowed(second, 'saved')).toBe(true)
    expect(allowed(main, 'saved')).toBe(false)
    expect(allowed(second, 'unrelated')).toBe(false)
    ownership.bindPty('saved', workspaceIdentityOf(LOCAL_EXECUTION_HOST_ID, pane.worktreeId))
    expect(allowed(second, 'saved')).toBe(false)
    expect(allowed(main, 'saved')).toBe(true)

    const swap = keepAbsentPaneBindingForSwap(
      { runtime: deps.runtime, store: deps.store, worktreeId: pane.worktreeId },
      { ...pane, ptyId: 'saved' }
    )
    expect(swap?.ptyId).toBe('saved')
    expect(allowed(second, 'saved')).toBe(true)
    expect(allowed(main, 'saved')).toBe(false)
  } finally {
    holders.dispose()
    setPtyHostBindings({})
  }
})

it.each(['survives', 'holder changes', 'owner changes', 'aborted'])(
  'rechecks the reserved pane after a relay restart during attach (%s)',
  async (scenario) => {
    const id = 'surviving-pty'
    let session = withBoundPane(getDefaultWorkspaceSession(), { ...pane, ptyId: id })
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: adoption only reads and persists the saved pane.
    const store = {
      getWorkspaceSession: () => session,
      persistPtyBinding: async () => true
    } as unknown as Store
    const previous = getLocalPtyProvider()
    const connecting = new DaemonPtyAdapter({ socketPath: '/unused', tokenPath: '/unused' })
    const current = new LocalPtyProvider()
    current.spawn = async ({ sessionId, attachOnly }) => {
      if (sessionId !== id || !attachOnly) {
        throw new Error('unexpected fresh spawn')
      }
      return { id, isReattach: true }
    }
    const abort = new AbortController()
    let held = true
    Object.assign(connecting, {
      ensureConnected: async () => {
        void runCoalescedDaemonRestart({ relayOnly: true }, async () => {
          await setImmediate()
          if (scenario === 'aborted') {
            abort.abort()
          } else if (scenario === 'owner changes') {
            session = withBoundPane(session, { ...pane, ptyId: 'successor' })
          } else if (scenario === 'holder changes') {
            held = false
          }
          setLocalPtyProvider(current)
          return { status: 'restarted', killedCount: 0 }
        })
      }
    })
    setLocalPtyProvider(connecting)
    try {
      const pending = adoptStablePane(undefined, store, {
        ...pane,
        cols: 80,
        rows: 24,
        signal: abort.signal,
        validateAttach: () => {
          if (!held) {
            throw new Error('terminal_pane_owner_changed')
          }
        }
      })
      const key = resolveEarlyPaneSpawnReservationKey(pane)!
      const reservation = paneSpawnReservationsByOwnerKey.get(key)
      if (scenario === 'survives') {
        const adopted = await pending
        expect(adopted?.operation?.acquisition?.reservation).toBe(reservation)
        expect(adopted?.result).toMatchObject({ id, isReattach: true })
      } else {
        await expect(pending).rejects.toThrow(
          scenario === 'aborted' ? 'client_disconnected' : 'terminal_pane_owner_changed'
        )
      }
      expect(paneSpawnReservationsByOwnerKey.has(key)).toBe(false)
    } finally {
      await settledDaemonRestart()
      setLocalPtyProvider(previous)
      connecting.dispose()
      clearProviderPtyState(id, { exitProven: true })
      deletePtyOwnership(id)
    }
  }
)

it('reattaches a live fallback pane when an adopted daemon restart only requests confirmation', async () => {
  const id = 'fallback-pty'
  const session = withBoundPane(getDefaultWorkspaceSession(), { ...pane, ptyId: id })
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: adoption only reads and persists the saved pane.
  const store = {
    getWorkspaceSession: () => session,
    persistPtyBinding: async () => true
  } as unknown as Store
  const previous = getLocalPtyProvider()
  setLocalPtyProvider(new LocalPtyProvider())
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: reattachment only resizes the existing process and returns its pid.
  ptyProcesses.set(id, { pid: 487, resize: () => {} } as unknown as IPty)
  const restart = Promise.withResolvers<void>()
  const pending = runCoalescedDaemonRestart({}, async () => {
    await restart.promise
    return {
      status: 'confirmation-required',
      killedCount: 0,
      adopted: { pid: 123, startedAtMs: 1, launchNonce: 'adopted' }
    }
  })
  try {
    const attach = adoptStablePane(undefined, store, { ...pane, cols: 80, rows: 24 })
    restart.resolve()
    expect((await attach)?.result).toMatchObject({ id, isReattach: true, pid: 487 })
  } finally {
    restart.resolve()
    await pending
    ptyProcesses.delete(id)
    setLocalPtyProvider(previous)
    clearProviderPtyState(id, { exitProven: true })
    deletePtyOwnership(id)
  }
})
