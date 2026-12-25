import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  attemptStablePaneAttach,
  reconcilePaneOwner
} from '../../../ipc/pty/pane/stable-pane-attach'
import {
  resolvePersistedStablePaneOwner,
  type StablePaneOwner
} from '../../../ipc/pty/pane/stable-owner'
import type { Store } from '../../../persistence/loading-store/store'
import { withDurableRuntimeStore } from '../../../runtime/construction/test-context/runtime-durable-store-fixture'
import type { PtyProcessInfo } from '../../../providers/pty/process-info'
import type { PtySpawnOptions } from '../../../providers/pty/provider-contract'
import type { PtySpawnResult } from '../../../providers/pty/spawn-result'
import { getDefaultWorkspaceSession } from '../../../../shared/orca-profiles/constants'
import type { WorkspaceSessionState } from '../../../../shared/workspace-session/workspace-session-state-types'
import { SessionNotFoundError } from '../../protocol/daemon-errors'
import type { DaemonPtyAdapter } from '../adapter/daemon-pty-adapter'
import type {
  DaemonIdentityChangeEvent,
  DaemonIdleRetirementResult
} from '../adapter/daemon-pty-adapter-options'
import { DaemonPtyRouter } from './daemon-pty-router'

const savedRow = { id: 'saved-pty', incarnationId: 'saved-incarnation', cwd: '/tmp', title: '' }
const savedResult = {
  id: 'saved-pty',
  incarnationId: 'saved-incarnation',
  pid: 123,
  isReattach: true
}
const refusal = 'terminal_pane_owner_unverified'
// parsePaneKey only accepts RFC 4122 UUID leaf IDs; a short placeholder never resolves an owner.
const leafId = '3f2b8c1e-6d4a-4f7b-9c2e-5a1d8e7f6b30'
const paneKey = `tab:${leafId}`
// A second pane in the same tab: absence of the saved process must never retire it.
const siblingLeafId = '9d4e2a7c-1b3f-4c8d-a6e5-0f7b3c2d1e98'
const siblingPaneKey = `tab:${siblingLeafId}`
const geometry = { cols: 80, rows: 24 }

function adapter(protocolVersion: number, rows: PtyProcessInfo[] = []) {
  const identityListeners = new Set<(event: DaemonIdentityChangeEvent) => void>()
  const port = {
    protocolVersion,
    listProcesses: vi.fn(async (_opts?: { deadlineMs?: number }) => rows),
    spawn: vi.fn(async (options: PtySpawnOptions): Promise<PtySpawnResult> => {
      if (options.attachOnly) {
        const row = rows.find(({ id }) => id === options.sessionId)
        if (row) {
          return { ...savedResult, id: row.id, incarnationId: row.incarnationId }
        }
        throw new SessionNotFoundError(options.sessionId ?? '')
      }
      return { id: options.sessionId ?? 'fresh', incarnationId: 'unrelated-incarnation' }
    }),
    listSessionsAndRelays: vi.fn(async () => ({ sessions: rows, liveRelays: 0 })),
    requestIdleRetirement: vi.fn(async (): Promise<DaemonIdleRetirementResult> => ({
      state: 'unverifiable'
    })),
    disconnectOnly: vi.fn(async () => {}),
    dispose: () => {},
    onData: () => () => {},
    onExit: () => () => {},
    getLastAuthenticatedDaemonIdentity: vi.fn((): { pid: number } | null => null),
    getActiveSessionIds: () => [],
    probePtyLiveness: async () => null,
    hasRetiredForIdle: () => false,
    onDaemonIdentityChanged: (listener: (event: DaemonIdentityChangeEvent) => void) => {
      identityListeners.add(listener)
      return () => identityListeners.delete(listener)
    }
  }
  return {
    ...port,
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: daemon boundary double for the production router.
    provider: port as unknown as DaemonPtyAdapter,
    changeIdentity: () => {
      for (const listener of identityListeners) {
        listener({
          previous: { pid: 1, startedAtMs: 1, launchNonce: 'a' },
          current: { pid: 2, startedAtMs: 2, launchNonce: 'b' }
        })
      }
    }
  }
}

function holdListing(endpoint: ReturnType<typeof adapter>) {
  const started = Promise.withResolvers<void>()
  const rows = Promise.withResolvers<PtyProcessInfo[]>()
  endpoint.listProcesses.mockImplementationOnce(() => {
    started.resolve()
    return rows.promise
  })
  return { started: started.promise, deliver: rows.resolve }
}

function savedSession(binding: { id: string; incarnationId: string }): WorkspaceSessionState {
  return {
    ...getDefaultWorkspaceSession(),
    tabsByWorktree: {
      worktree: [
        {
          id: 'tab',
          ptyId: null,
          worktreeId: 'worktree',
          title: 'Terminal',
          customTitle: null,
          color: null,
          sortOrder: 0,
          createdAt: 1
        }
      ]
    },
    terminalLayoutsByTabId: {
      tab: {
        root: {
          type: 'split',
          direction: 'vertical',
          first: { type: 'leaf', leafId },
          second: { type: 'leaf', leafId: siblingLeafId }
        },
        activeLeafId: leafId,
        expandedLeafId: null,
        ptyIdsByLeafId: { [leafId]: binding.id, [siblingLeafId]: 'sibling-pty' }
      }
    },
    terminalPtyIncarnationsByPaneKey: {
      [paneKey]: binding.incarnationId,
      [siblingPaneKey]: 'sibling-incarnation'
    }
  }
}

function pane(router: DaemonPtyRouter, persisted = savedRow) {
  let session = savedSession(persisted)
  // The Store's binding retirement and incarnation fence, applied to this mutable session.
  const storePort = withDurableRuntimeStore({
    getWorkspaceSession: () => session,
    parts: {
      sessionSnapshots: {
        setWorkspaceSession: (next: WorkspaceSessionState) => {
          session = next
        }
      }
    },
    flushOrThrow: () => undefined
  })
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: exercise the real persisted owner reader with its store boundary.
  const store = storePort as unknown as Store
  const currentOwner = (): StablePaneOwner | null => {
    const owner = resolvePersistedStablePaneOwner(store, paneKey, 'worktree', null)
    return owner
      ? { ...owner, hasPersistedBinding: true, persistedIncarnationId: owner.incarnationId }
      : null
  }
  const resolveOwner = () => {
    const owner = currentOwner()
    if (!owner) {
      throw new Error('Missing persisted fixture pane')
    }
    return owner
  }
  const fresh = vi.fn(async () => await router.spawn({ ...geometry, isNewSession: true }))
  const attach = (signal?: AbortSignal, attachOnlyView?: true) =>
    attemptStablePaneAttach({
      runtime: undefined,
      store,
      worktreeId: 'worktree',
      owner: resolveOwner(),
      resolveOwner: currentOwner,
      provider: router,
      spawnOptions: { ...geometry, signal },
      attachOnlyView
    })
  return {
    attach,
    adopt: () =>
      reconcilePaneOwner({
        owner: resolveOwner(),
        resolveOwner: currentOwner,
        attach: async () => {
          const result = await attach()
          return 'attached' in result ? result.attached.result : null
        },
        fresh
      }),
    session: () => session,
    rebind: (binding: { id: string; incarnationId: string }) => {
      session = savedSession(binding)
    },
    expectBindingPreserved: () => {
      expect(fresh).not.toHaveBeenCalled()
      expect(session).toEqual(savedSession(persisted))
    }
  }
}

const routers: DaemonPtyRouter[] = []
function openRouter(current: ReturnType<typeof adapter>, ...legacy: ReturnType<typeof adapter>[]) {
  const router = new DaemonPtyRouter({
    current: current.provider,
    legacy: legacy.map(({ provider }) => provider)
  })
  routers.push(router)
  return router
}

afterEach(() => {
  for (const router of routers.splice(0)) {
    router.dispose()
  }
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe('stable pane adoption after a stale owner inventory', () => {
  it('reattaches the saved v63 incarnation after an unrelated v64 spawn publishes its route', async () => {
    const current = adapter(64)
    const legacy = adapter(63, [savedRow])
    const router = openRouter(current, legacy)
    const saved = pane(router)
    const first = holdListing(legacy)
    const pending = saved.adopt()
    await first.started
    await router.spawn({ ...geometry, sessionId: 'unrelated', isNewSession: true })
    first.deliver([savedRow])

    await expect(pending).resolves.toEqual(savedResult)
    expect(legacy.spawn).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ sessionId: 'saved-pty', attachOnly: true })
    )
    saved.expectBindingPreserved()
  })

  it.each(['owner', 'empty', 'superseded'] as const)(
    'discards a %s snapshot after a previously requested legacy retirement acknowledges',
    async (scenario) => {
      const current = adapter(64)
      const liveRows: PtyProcessInfo[] = []
      const legacy = adapter(63, liveRows)
      const idle = adapter(62)
      const retirementStarted = Promise.withResolvers<void>()
      const retirementReply = Promise.withResolvers<DaemonIdleRetirementResult>()
      const retired = Promise.withResolvers<void>()
      idle.requestIdleRetirement.mockImplementationOnce(() => {
        retirementStarted.resolve()
        return retirementReply.promise
      })
      idle.disconnectOnly.mockImplementationOnce(async () => retired.resolve())
      legacy.listSessionsAndRelays.mockResolvedValue({ sessions: [], liveRelays: 1 })
      const router = openRouter(current, legacy, idle)
      await router.discoverLegacySessions()
      await retirementStarted.promise
      liveRows.push(savedRow)

      const saved = pane(router)
      const first = holdListing(legacy)
      const second = holdListing(legacy)
      const pending = saved.adopt()
      await first.started
      retirementReply.resolve({ state: 'retiring' })
      await retired.promise
      first.deliver(scenario === 'empty' ? [] : [savedRow])

      // Fail promptly on the old router, which refuses before observing the second list.
      const outcome = await Promise.race([
        second.started.then(() => 'lookup'),
        pending.then(
          () => 'attached',
          () => 'refused'
        )
      ])
      expect(outcome).toBe('lookup')
      expect(router.getLegacyAdapters()).toEqual([legacy.provider])
      expect(idle.listProcesses).toHaveBeenCalledTimes(2) // Discovery and the first attach wave.
      if (scenario === 'superseded') {
        current.changeIdentity()
      }
      second.deliver([savedRow])

      if (scenario === 'superseded') {
        await expect(pending).rejects.toThrow(refusal)
        expect(legacy.spawn).not.toHaveBeenCalled()
      } else {
        await expect(pending).resolves.toEqual(savedResult)
      }
      saved.expectBindingPreserved()
    }
  )

  it('retires only the saved binding when every current generation lists no owner', async () => {
    const router = openRouter(adapter(64), adapter(63))
    const saved = pane(router)

    await expect(saved.attach()).resolves.toEqual({ absent: true })
    const after = saved.session()
    expect(after.terminalLayoutsByTabId.tab?.ptyIdsByLeafId).toEqual({
      [siblingLeafId]: 'sibling-pty'
    })
    expect(after.terminalPtyIncarnationsByPaneKey).toEqual({
      [siblingPaneKey]: 'sibling-incarnation'
    })
    // The pane itself stays so the caller can start a fresh process in it.
    expect(after.terminalLayoutsByTabId.tab?.root).toEqual(
      savedSession(savedRow).terminalLayoutsByTabId.tab?.root
    )
    expect(after.tabsByWorktree).toEqual(savedSession(savedRow).tabsByWorktree)
  })

  it('keeps the saved binding when a generation cannot list its sessions', async () => {
    const legacy = adapter(63)
    legacy.listProcesses.mockRejectedValue(new Error('listing unavailable'))
    const saved = pane(openRouter(adapter(64), legacy))

    await expect(saved.attach()).rejects.toThrow(refusal)
    saved.expectBindingPreserved()
  })

  it.each([
    ['a respawned incarnation', { id: 'saved-pty', incarnationId: 'respawned-incarnation' }],
    ['another terminal', { id: 'other-pty', incarnationId: 'other-incarnation' }]
  ])('keeps a binding that moved to %s while the empty inventory was listed', async (_, moved) => {
    const legacy = adapter(63)
    const saved = pane(openRouter(adapter(64), legacy))
    const listing = holdListing(legacy)
    const pending = saved.attach()
    await listing.started
    saved.rebind(moved)
    listing.deliver([])

    await expect(pending).resolves.toEqual({
      lostTo: expect.objectContaining({
        ptyId: moved.id,
        persistedIncarnationId: moved.incarnationId
      })
    })
    expect(saved.session()).toEqual(savedSession(moved))
  })
})
