import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import {
  createStore,
  closeTestStores,
  makeRepo,
  testState
} from '../persistence/persistence-test-harness'
import * as sources from '../runtime/window-ownership/window-ownership-quiesce-sources'
import { OrcaRuntimeService } from '../runtime/orca-runtime'
import { createBackendCoreIpcHost } from './backend-core-ipc-host'
import { registerBackendCatalogIpcHandlers } from './backend-catalog-ipc-registration'
import { installBackendWindowHost } from './backend-window-host'
import { rescanWorktreesWhenWslDistroRuns } from '../ipc/worktrees/listing/wsl-stopped-worktree-listing'
import * as scans from '../ipc/worktrees/listing/detected-worktree-scan-cache'
import { WslDistroStoppedError } from '../wsl/filesystem/wsl-unc-access-gate'
import { _pendingWslStoppedWorktreeRescanCount } from '../wsl/discovery/wsl-stopped-worktree-rescan-registry'
import {
  noteWslDistroWoken,
  hasWslDistroWorkDeferred
} from '../wsl/discovery/wsl-background-distro-gate'

async function catalog(folder = true) {
  testState.dir = await mkdtemp(join(tmpdir(), 'backend-worktree-'))
  const store = createStore()
  store.addRepo(
    makeRepo({
      id: 'existing',
      path: testState.dir,
      ...(folder ? { kind: 'folder' as const } : {})
    })
  )
  const runtime = new OrcaRuntimeService(store)
  runtime.noteWindowLayoutSubscriptionOpened('main')
  const events: unknown[] = []
  const host = createBackendCoreIpcHost({
    sendToRenderer: (id, channel, args) => events.push([id, channel, ...args])
  })
  const install = () => {
    const disposeCatalog = registerBackendCatalogIpcHandlers({
      store,
      runtime,
      registrar: host.registrar,
      userDataPath: testState.dir,
      rewatchMountedPaths: () => {},
      hostSend: async (id, channel, args) => {
        events.push([id, channel, ...args])
      }
    })
    const windowHost = installBackendWindowHost({
      runtime,
      registrar: host.registrar,
      callHost: async (params) =>
        params.op === 'window' && params.action.type === 'release'
          ? {
              rendererId: 1,
              response: { transferId: params.action.request.transferId, heldInput: {} }
            }
          : null
    })
    return async () => {
      windowHost.dispose()
      await disposeCatalog()
    }
  }
  let dispose = install()
  return {
    runtime,
    host,
    events,
    visibility(windows: { windowKey: string; crashed?: boolean }[], reconnected = false) {
      host.notify({
        channel: 'window:visibility',
        senderId: 0,
        args: [
          {
            live: true,
            visible: true,
            battery: false,
            focused: false,
            reconnected,
            windows: [
              {
                windowKey: 'main',
                kind: 'main',
                rendererId: 1,
                windowId: 1,
                crashed: false,
                focused: false
              },
              ...windows.map((w, i) => ({
                windowKey: w.windowKey,
                kind: 'workspace',
                rendererId: 100 + i,
                windowId: 200 + i,
                crashed: w.crashed ?? false,
                focused: false
              }))
            ]
          }
        ]
      })
    },
    async restart() {
      await dispose()
      dispose = install()
    },
    async close() {
      await dispose()
      host.dispose()
      await closeTestStores()
      await rm(testState.dir, { recursive: true, force: true })
    }
  }
}

it('keeps a secondary claim after renderer recovery but releases it on unregister even if the key returns', async () => {
  const c = await catalog()
  try {
    const windowKey = 'secondary'
    c.visibility([{ windowKey }])
    c.runtime.noteWindowLayoutSubscriptionOpened(windowKey)
    const created = await c.host.invoke(
      {
        channel: 'worktrees:create',
        senderId: 19,
        senderWindow: { kind: 'workspace', windowKey },
        args: [{ repoId: 'existing', name: 'Secondary' }]
      },
      new AbortController().signal
    )
    expect(created).toMatchObject({ ownerWindowKey: windowKey })
    expect(c.events).not.toContainEqual([19, 'ownership:createdElsewhere', expect.anything()])
    expect(c.runtime.windowOwnership.hasSecondaryClaims()).toBe(true)
    // Deliver both updates before the queued ownership mutation runs.
    c.visibility([{ windowKey, crashed: true }])
    c.visibility([{ windowKey, crashed: false }])
    await c.runtime.windowOwnership.waitForOwnershipSettled()
    expect(c.runtime.windowOwnership.hasSecondaryClaims()).toBe(true)
    // Recover while the release is awaiting its skipped source.
    const quiesce = sources.quiesceAffectedSources
    const pending = vi
      .spyOn(sources, 'quiesceAffectedSources')
      .mockImplementationOnce(async (args) => {
        const result = await quiesce(args)
        c.visibility([{ windowKey, crashed: false }])
        return result
      })
    try {
      c.visibility([{ windowKey, crashed: true }])
      await c.runtime.windowOwnership.waitForOwnershipSettled()
      expect(c.runtime.windowOwnership.hasSecondaryClaims()).toBe(true)
    } finally {
      pending.mockRestore()
    }
    c.visibility([])
    c.visibility([{ windowKey }])
    await c.runtime.windowOwnership.waitForOwnershipSettled()
    expect(c.runtime.windowOwnership.hasSecondaryClaims()).toBe(false)
  } finally {
    await c.close()
  }
})

it('reconciles worktrees within the same local repo only on reconnect', async () => {
  const c = await catalog()
  try {
    c.visibility([])
    expect(c.events).toEqual([])
    c.visibility([], true)
    c.visibility([])
    expect(c.events).toEqual([[null, 'worktrees:changed', { repoId: 'existing' }]])
  } finally {
    await c.close()
  }
})

it('releases WSL holds and rejects late scans across catalog replacement', async () => {
  const c = await catalog(false)
  const late = Promise.withResolvers<never>()
  const scan = vi.spyOn(scans, 'listDetectedGitWorktrees').mockReturnValueOnce(late.promise)
  try {
    const baseline = _pendingWslStoppedWorktreeRescanCount()
    const listing = c.host.invoke(
      { channel: 'worktrees:listDetected', senderId: 17, args: [{ repoId: 'existing' }] },
      new AbortController().signal
    )
    rescanWorktreesWhenWslDistroRuns('existing', 'Ubuntu')
    expect(_pendingWslStoppedWorktreeRescanCount()).toBe(baseline + 1)
    await c.restart()
    late.reject(new WslDistroStoppedError('Ubuntu'))
    await expect(listing).resolves.toMatchObject({ wslDistroStopped: { distro: 'Ubuntu' } })
    expect(_pendingWslStoppedWorktreeRescanCount()).toBe(baseline)
    expect(hasWslDistroWorkDeferred(['worktree-scan:existing'])).toBe(false)
    noteWslDistroWoken('Ubuntu')
    expect(c.events).toEqual([])
  } finally {
    scan.mockRestore()
    await c.close()
  }
})
