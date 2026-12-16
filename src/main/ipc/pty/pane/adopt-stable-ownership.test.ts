import { expect, it } from 'vitest'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host/execution-host'
import { workspaceIdentityOf } from '../../../../shared/window-ownership/window-claims'
import { WindowOwnershipService } from '../../../runtime/window-ownership/window-ownership'
import { keepAbsentPaneBindingForSwap } from './absent-pane-owner'
import { FakeWindow, fakeInvokeEvent } from '../delivery/pty-window-holder-test-harness'
import { PtyWindowHolderRegistry } from '../delivery/pty-window-holder'
import { mayAttachPty } from '../ipc/attach-pane'
import { setPtyHostBindings } from '../pty-host-bindings'
import { adoptStablePane } from './adopt-stable'
import { reservePaneSpawn, resolvePaneSpawnReservation } from './spawn-reservation'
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
