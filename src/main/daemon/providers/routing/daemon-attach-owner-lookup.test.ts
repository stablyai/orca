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
import { PromiseSettlementWaiters } from '../../../../shared/concurrency/promise-settlement-waiters'
import { getDefaultWorkspaceSession } from '../../../../shared/orca-profiles/constants'
import type { WorkspaceSessionState } from '../../../../shared/workspace-session/workspace-session-state-types'
import { PANE_NOT_LIVE_ERROR } from '../../../../shared/terminal/pty/lifecycle/pane-attach-only-view'
import {
  SessionNotFoundError,
  TerminalSessionOwnerUnverifiedError
} from '../../protocol/daemon-errors'
import type { DaemonPtyAdapter } from '../adapter/daemon-pty-adapter'
import type {
  DaemonIdentityChangeEvent,
  DaemonIdleRetirementResult
} from '../adapter/daemon-pty-runtime-state'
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

function unreachableLegacy(
  platform: NodeJS.Platform,
  code: 'ECONNREFUSED' | 'ENOENT',
  signal: 'ESRCH' | 'EPERM' | 'occupied'
) {
  const pid = 57_431
  const signalProcess = process.kill.bind(process)
  vi.spyOn(process, 'platform', 'get').mockReturnValue(platform)
  vi.spyOn(process, 'kill').mockImplementation((target, sent) => {
    if (target !== pid || sent !== 0) {
      return signalProcess(target, sent)
    }
    if (signal === 'occupied') {
      return true
    }
    throw Object.assign(new Error('signal failed'), { code: signal })
  })
  const legacy = adapter(63)
  legacy.getLastAuthenticatedDaemonIdentity.mockReturnValue({ pid })
  legacy.listProcesses.mockRejectedValue(
    Object.assign(new Error('connect failed'), { syscall: 'connect', code })
  )
  return legacy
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
    setWorkspaceSession: (next: WorkspaceSessionState) => {
      session = next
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

  it('keeps verified absence typed and the attach-only view cannot replace the pane', async () => {
    const router = openRouter(adapter(64), adapter(63))
    const saved = pane(router)
    await expect(
      router.spawn({ ...geometry, sessionId: 'saved-pty', attachOnly: true })
    ).rejects.toBeInstanceOf(SessionNotFoundError)
    await expect(saved.attach(undefined, true)).rejects.toThrow(PANE_NOT_LIVE_ERROR)
    saved.expectBindingPreserved()
  })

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

  it.each([
    ['linux', 'ECONNREFUSED'],
    ['win32', 'ENOENT']
  ] as const)(
    'counts a legacy generation as empty on %s after connect %s and process exit',
    async (platform, code) => {
      const legacy = unreachableLegacy(platform, code, 'ESRCH')
      const current = adapter(64)
      const router = openRouter(current, legacy)
      await expect(
        router.spawn({ ...geometry, sessionId: 'saved-pty', attachOnly: true })
      ).rejects.toBeInstanceOf(SessionNotFoundError)
      expect(router.getLegacyAdapters()).toEqual([])
      expect(current.listProcesses).toHaveBeenCalledTimes(1)
      expect(legacy.listProcesses).toHaveBeenCalledTimes(1)
    }
  )

  it('restores on the current daemon and lists after a drained Windows generation exits', async () => {
    const legacy = unreachableLegacy('win32', 'ENOENT', 'ESRCH')
    const router = openRouter(adapter(64), legacy)
    await expect(router.spawn({ ...geometry, sessionId: 'saved-pty' })).resolves.toMatchObject({
      id: 'saved-pty'
    })
    await expect(router.listProcesses()).resolves.toEqual([])
    expect(router.getLegacyAdapters()).toEqual([])
  })

  it.each(['occupied', 'EPERM'] as const)(
    'keeps a Windows generation whose pipe is missing while its PID is %s',
    async (signal) => {
      const legacy = unreachableLegacy('win32', 'ENOENT', signal)
      const router = openRouter(adapter(64), legacy)
      await expect(router.spawn({ ...geometry, sessionId: 'saved-pty' })).rejects.toBeInstanceOf(
        TerminalSessionOwnerUnverifiedError
      )
      await expect(router.listProcesses()).rejects.toMatchObject({ code: 'ENOENT' })
      expect(router.getLegacyAdapters()).toEqual([legacy.provider])
    }
  )
})

describe('caller deadlines for shared attach inventory', () => {
  it.each(['abort', 'timeout'] as const)(
    'keeps the retry wave usable for a later waiter after caller %s',
    async (departure) => {
      vi.useFakeTimers({ toFake: ['Date', 'performance', 'setTimeout', 'clearTimeout'] })
      const current = adapter(64)
      const legacy = adapter(63, [savedRow])
      const router = openRouter(current, legacy)
      const first = holdListing(legacy)
      const second = holdListing(legacy)
      const controller = new AbortController()
      const original = pane(router).attach(controller.signal)
      const refusalCheck = expect(original).rejects.toThrow(
        departure === 'abort' ? 'client_disconnected' : refusal
      )
      await first.started
      vi.advanceTimersByTime(1_900)
      current.changeIdentity()
      first.deliver([savedRow])
      expect(
        await Promise.race([second.started.then(() => 'retry'), original.catch(() => 'refused')])
      ).toBe('retry')
      const retryStartedAt = Date.now()
      const later = pane(router).attach()
      if (departure === 'abort') {
        controller.abort()
      }
      await vi.advanceTimersByTimeAsync(101)
      await refusalCheck
      expect(legacy.listProcesses).toHaveBeenLastCalledWith({ deadlineMs: retryStartedAt + 2_000 })
      second.deliver([savedRow])
      await expect(later).resolves.toMatchObject({ attached: { result: savedResult } })
      expect(current.listProcesses).toHaveBeenCalledTimes(2)
      expect(legacy.listProcesses).toHaveBeenCalledTimes(2)
      expect(vi.getTimerCount()).toBe(0)
    }
  )

  it('joins a short diagnostic wave and refuses current partial evidence without retrying', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'performance', 'setTimeout', 'clearTimeout'] })
    const current = adapter(64)
    const legacy = adapter(63)
    const router = openRouter(current, legacy)
    const diagnosticDeadline = Date.now() + 100
    legacy.listProcesses.mockImplementationOnce(
      ({ deadlineMs } = {}) =>
        new Promise((_, reject) => {
          setTimeout(() => reject(new Error('listing timed out')), (deadlineMs ?? 0) - Date.now())
        })
    )
    const diagnostic = router.listProcesses({ deadlineMs: diagnosticDeadline }).catch(() => null)
    const saved = pane(router)
    const pending = expect(saved.adopt()).rejects.toThrow(refusal)
    await vi.advanceTimersByTimeAsync(100)
    await pending
    await diagnostic
    expect(legacy.listProcesses).toHaveBeenCalledExactlyOnceWith({ deadlineMs: diagnosticDeadline })
    expect(current.listProcesses).toHaveBeenCalledTimes(1)
    saved.expectBindingPreserved()
  })

  it('reuses a partial exact-match snapshot without moving its expiry', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'performance', 'setTimeout', 'clearTimeout'] })
    const peer = { ...savedRow, id: 'peer-pty', incarnationId: 'peer-incarnation' }
    const late = { ...savedRow, id: 'late-pty', incarnationId: 'late-incarnation' }
    const current = adapter(64)
    const legacy = adapter(63, [savedRow, peer, late])
    current.listProcesses.mockRejectedValueOnce(new Error('unavailable'))
    const router = openRouter(current, legacy)

    await expect(pane(router).adopt()).resolves.toEqual(savedResult)
    vi.advanceTimersByTime(750)
    await expect(pane(router, peer).adopt()).resolves.toMatchObject({
      id: 'peer-pty',
      incarnationId: 'peer-incarnation'
    })
    expect(legacy.listProcesses).toHaveBeenCalledTimes(1)
    vi.advanceTimersByTime(250)
    await expect(pane(router, late).adopt()).resolves.toMatchObject({
      id: 'late-pty',
      incarnationId: 'late-incarnation'
    })
    expect(legacy.listProcesses).toHaveBeenCalledTimes(2)
  })

  it.each(['before lookup', 'during lookup', 'at fulfillment', 'at expiry'] as const)(
    'gives disconnect precedence when aborted %s',
    async (when) => {
      vi.useFakeTimers({ toFake: ['Date', 'performance', 'setTimeout', 'clearTimeout'] })
      const current = adapter(64)
      const legacy = adapter(63, [savedRow])
      const router = openRouter(current, legacy)
      const first = holdListing(legacy)
      const controller = new AbortController()
      const wait = PromiseSettlementWaiters.prototype.wait
      if (when === 'at fulfillment') {
        vi.spyOn(PromiseSettlementWaiters.prototype, 'wait').mockImplementation(function (
          this: PromiseSettlementWaiters<unknown>,
          options
        ) {
          return wait.call(this, options).then((snapshot) => {
            controller.abort()
            return snapshot
          })
        })
      }
      if (when === 'before lookup') {
        controller.abort()
      }
      const pending = expect(pane(router).attach(controller.signal)).rejects.toThrow(
        'client_disconnected'
      )
      if (when !== 'before lookup') {
        await first.started
        current.changeIdentity()
        if (when === 'at fulfillment') {
          first.deliver([savedRow])
        } else {
          if (when === 'at expiry') {
            vi.advanceTimersByTime(2_000)
          }
          controller.abort()
        }
      }
      await pending
      first.deliver([savedRow])
      expect(legacy.listProcesses).toHaveBeenCalledTimes(when === 'before lookup' ? 0 : 1)
      expect(legacy.spawn).not.toHaveBeenCalled()
      expect(vi.getTimerCount()).toBe(0)
    }
  )

  it('refuses a fulfilled result when the monotonic cutoff arrives before its continuation', async () => {
    let now = 0
    vi.spyOn(performance, 'now').mockImplementation(() => now)
    const wait = PromiseSettlementWaiters.prototype.wait
    vi.spyOn(PromiseSettlementWaiters.prototype, 'wait').mockImplementation(function (
      this: PromiseSettlementWaiters<unknown>,
      options
    ) {
      return wait.call(this, options).then((snapshot) => {
        now = 2_000
        return snapshot
      })
    })
    const current = adapter(64)
    const legacy = adapter(63, [savedRow])
    const router = openRouter(current, legacy)
    const first = holdListing(legacy)
    const pending = expect(pane(router).attach()).rejects.toThrow(refusal)
    await first.started
    first.deliver([savedRow])
    await pending
    expect(legacy.spawn).not.toHaveBeenCalled()
  })
})
