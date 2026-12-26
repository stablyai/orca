import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createTestStore, seedStore } from '../../../testing/app-store-test-fixture'
import { makeTab } from '../../../terminals/testing/terminal-tab.test-fixture'
import { makeWorktree } from '../worktree.test-fixture'
import { publicRuntimeEnvironment } from '@/runtime/rpc/testing/paired-runtime-environment-test-fixture'
import type { DetectedWorktree, Worktree } from '../../../../../../shared/worktree/types'

const REPO_ID = 'repo-1'
const WORKTREE_PATH = '/tmp/repo-1-feature'
const WORKTREE_ID = `${REPO_ID}::${WORKTREE_PATH}`

function setupOrphanStore(options: {
  worktrees: Worktree[]
  detectedWorktrees?: DetectedWorktree[]
  removeImpl?: () => Promise<Record<string, unknown>>
  forgetLocalImpl?: () => Promise<Record<string, unknown>>
  withSavedRuntime?: boolean
}) {
  const remove = vi.fn(
    options.removeImpl ??
      (async () => {
        throw new Error(
          `Error invoking remote method 'worktrees:remove': Error: Repo not found: ${REPO_ID}`
        )
      })
  )
  const forgetLocal = vi.fn(options.forgetLocalImpl ?? (async () => ({})))
  const listRuntimes = vi.fn().mockResolvedValue([])
  const cleanupVm = vi.fn().mockResolvedValue({})

  Object.defineProperty(globalThis, 'window', {
    value: {
      api: {
        worktrees: { remove, forgetLocal },
        hooks: { getTrust: vi.fn().mockResolvedValue({ trusted: true, hooks: null }) },
        ephemeralVm: { listRuntimes, cleanup: cleanupVm }
      }
    },
    configurable: true,
    writable: true
  })

  const store = createTestStore()
  const tab = makeTab({ id: 'tab-1', worktreeId: WORKTREE_ID })
  seedStore(store, {
    repos: [],
    worktreesByRepo: { [REPO_ID]: options.worktrees },
    ...(options.detectedWorktrees
      ? {
          detectedWorktreesByRepo: {
            [REPO_ID]: {
              repoId: REPO_ID,
              authoritative: true,
              source: 'git' as const,
              worktrees: options.detectedWorktrees
            }
          }
        }
      : {}),
    tabsByWorktree: { [WORKTREE_ID]: [tab] },
    activeWorktreeId: WORKTREE_ID,
    runtimeEnvironments: options.withSavedRuntime
      ? [publicRuntimeEnvironment({ id: 'env-1' })]
      : [],
    runtimeEnvironmentCatalogHydrated: true,
    fetchWorktrees: vi.fn().mockResolvedValue(true),
    deleteManagedBrowserSessionProfile: vi.fn().mockResolvedValue(undefined),
    shutdownWorktreeBrowsers: vi.fn().mockResolvedValue(undefined),
    shutdownWorktreeTerminals: vi.fn().mockResolvedValue(undefined)
  })
  return { store, remove, forgetLocal, listRuntimes, cleanupVm }
}

describe('orphaned worktree removal (#12875)', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('falls back to forgetLocal only on an exact local Repo not found error for this repo', async () => {
    const exact = setupOrphanStore({
      worktrees: [
        makeWorktree({ id: WORKTREE_ID, repoId: REPO_ID, path: WORKTREE_PATH, hostId: 'local' })
      ]
    })
    const result = await exact.store
      .getState()
      .removeWorktree({ id: WORKTREE_ID, executionHostId: 'local' }, false)

    expect(result).toEqual({ ok: true })
    expect(exact.remove).toHaveBeenCalledTimes(1)
    expect(exact.forgetLocal).toHaveBeenCalledTimes(1)
    expect(exact.store.getState().worktreesByRepo[REPO_ID]).toHaveLength(0)
    expect(exact.store.getState().tabsByWorktree[WORKTREE_ID]).toBeUndefined()
    expect(exact.store.getState().activeWorktreeId).not.toBe(WORKTREE_ID)

    const mismatched = setupOrphanStore({
      worktrees: [
        makeWorktree({ id: WORKTREE_ID, repoId: REPO_ID, path: WORKTREE_PATH, hostId: 'local' })
      ],
      removeImpl: async () => {
        throw new Error(
          "Error invoking remote method 'worktrees:remove': Error: Repo not found: other-repo"
        )
      }
    })
    const mismatchedResult = await mismatched.store
      .getState()
      .removeWorktree({ id: WORKTREE_ID, executionHostId: 'local' }, false)
    expect(mismatchedResult.ok).toBe(false)
    expect(mismatched.forgetLocal).not.toHaveBeenCalled()

    const cleanup = setupOrphanStore({
      worktrees: [
        makeWorktree({ id: WORKTREE_ID, repoId: REPO_ID, path: WORKTREE_PATH, hostId: 'local' })
      ]
    })
    const cleanupResult = await cleanup.store
      .getState()
      .removeWorktree({ id: WORKTREE_ID, executionHostId: 'local' }, false, {
        requireMissingCheckout: true
      })
    expect(cleanupResult.ok).toBe(false)
    expect(cleanup.forgetLocal).not.toHaveBeenCalled()
  })

  it('allows forget-local for an unstamped orphan with saved runtimes while keeping non-forget and ambiguous twins closed', async () => {
    const orphan = setupOrphanStore({
      worktrees: [makeWorktree({ id: WORKTREE_ID, repoId: REPO_ID, path: WORKTREE_PATH })],
      withSavedRuntime: true
    })
    const nonForget = await orphan.store
      .getState()
      .removeWorktree({ id: WORKTREE_ID, executionHostId: null }, false)
    expect(nonForget.ok).toBe(false)
    expect(orphan.remove).not.toHaveBeenCalled()
    expect(orphan.forgetLocal).not.toHaveBeenCalled()

    const forgotten = await orphan.store
      .getState()
      .removeWorktree({ id: WORKTREE_ID, executionHostId: null }, false, { mode: 'forget-local' })
    expect(forgotten).toEqual({ ok: true })
    expect(orphan.forgetLocal).toHaveBeenCalledTimes(1)
    expect(orphan.listRuntimes).not.toHaveBeenCalled()
    expect(orphan.store.getState().worktreesByRepo[REPO_ID]).toHaveLength(0)

    const ambiguous = setupOrphanStore({
      worktrees: [
        makeWorktree({ id: WORKTREE_ID, repoId: REPO_ID, path: WORKTREE_PATH, hostId: 'local' }),
        makeWorktree({
          id: WORKTREE_ID,
          repoId: REPO_ID,
          path: WORKTREE_PATH,
          hostId: 'ssh:host-a'
        })
      ],
      withSavedRuntime: true
    })
    const ambiguousResult = await ambiguous.store
      .getState()
      .removeWorktree({ id: WORKTREE_ID, executionHostId: null }, false, { mode: 'forget-local' })
    expect(ambiguousResult.ok).toBe(false)
    expect(ambiguous.remove).not.toHaveBeenCalled()
    expect(ambiguous.forgetLocal).not.toHaveBeenCalled()

    // Unstamped row paired with multi-host twins in detectedWorktreesByRepo must still fail closed.
    const detectedTwin = setupOrphanStore({
      worktrees: [makeWorktree({ id: WORKTREE_ID, repoId: REPO_ID, path: WORKTREE_PATH })],
      detectedWorktrees: [
        {
          ...makeWorktree({
            id: WORKTREE_ID,
            repoId: REPO_ID,
            path: WORKTREE_PATH,
            hostId: 'ssh:host-a'
          }),
          ownership: 'orca-managed',
          selectedCheckout: false,
          visible: true
        },
        {
          ...makeWorktree({
            id: WORKTREE_ID,
            repoId: REPO_ID,
            path: WORKTREE_PATH,
            hostId: 'local'
          }),
          ownership: 'orca-managed',
          selectedCheckout: false,
          visible: true
        }
      ],
      withSavedRuntime: true
    })
    const detectedTwinResult = await detectedTwin.store
      .getState()
      .removeWorktree({ id: WORKTREE_ID, executionHostId: null }, false, { mode: 'forget-local' })
    expect(detectedTwinResult.ok).toBe(false)
    expect(detectedTwin.forgetLocal).not.toHaveBeenCalled()

    Reflect.set(globalThis, '__ORCA_WEB_CLIENT__', true)
    try {
      const webLocal = setupOrphanStore({
        worktrees: [
          makeWorktree({ id: WORKTREE_ID, repoId: REPO_ID, path: WORKTREE_PATH, hostId: 'local' })
        ]
      })
      const webLocalResult = await webLocal.store
        .getState()
        .removeWorktree({ id: WORKTREE_ID, executionHostId: 'local' }, false)
      expect(webLocalResult.ok).toBe(false)
      expect(webLocal.forgetLocal).not.toHaveBeenCalled()

      const webOrphan = setupOrphanStore({
        worktrees: [makeWorktree({ id: WORKTREE_ID, repoId: REPO_ID, path: WORKTREE_PATH })],
        withSavedRuntime: true
      })
      const webOrphanResult = await webOrphan.store
        .getState()
        .removeWorktree({ id: WORKTREE_ID, executionHostId: null }, false, { mode: 'forget-local' })
      expect(webOrphanResult.ok).toBe(false)
      expect(webOrphan.forgetLocal).not.toHaveBeenCalled()
    } finally {
      Reflect.deleteProperty(globalThis, '__ORCA_WEB_CLIENT__')
    }
  })

  it('skips ephemeral VM cleanup during forget-local on runtime-backed orphans and same-id twins', async () => {
    const runtimeHost = 'runtime:env-1' as const
    const solo = setupOrphanStore({
      worktrees: [
        makeWorktree({
          id: WORKTREE_ID,
          repoId: REPO_ID,
          path: WORKTREE_PATH,
          hostId: runtimeHost
        })
      ],
      withSavedRuntime: true
    })
    const soloResult = await solo.store
      .getState()
      .removeWorktree({ id: WORKTREE_ID, executionHostId: runtimeHost }, false, {
        mode: 'forget-local'
      })
    expect(soloResult).toEqual({ ok: true })
    expect(solo.forgetLocal).toHaveBeenCalledTimes(1)
    expect(solo.listRuntimes).not.toHaveBeenCalled()
    expect(solo.cleanupVm).not.toHaveBeenCalled()

    const twin = setupOrphanStore({
      worktrees: [
        makeWorktree({
          id: WORKTREE_ID,
          repoId: REPO_ID,
          path: WORKTREE_PATH,
          hostId: runtimeHost
        }),
        makeWorktree({
          id: WORKTREE_ID,
          repoId: REPO_ID,
          path: WORKTREE_PATH,
          hostId: 'local'
        })
      ],
      withSavedRuntime: true
    })
    const twinResult = await twin.store
      .getState()
      .removeWorktree({ id: WORKTREE_ID, executionHostId: runtimeHost }, false, {
        mode: 'forget-local'
      })
    expect(twinResult).toEqual({ ok: true })
    expect(twin.forgetLocal).toHaveBeenCalledTimes(1)
    expect(twin.listRuntimes).not.toHaveBeenCalled()
    expect(twin.cleanupVm).not.toHaveBeenCalled()
    expect(twin.store.getState().worktreesByRepo[REPO_ID]).toHaveLength(1)
    expect(twin.store.getState().worktreesByRepo[REPO_ID][0].hostId).toBe('local')
  })

  it('omits only the unstamped orphan row when another host publishes a same-ID row while forgetLocal is pending', async () => {
    let releaseForget!: () => void
    const orphanRow = makeWorktree({ id: WORKTREE_ID, repoId: REPO_ID, path: WORKTREE_PATH })
    const remoteTwin = makeWorktree({
      id: WORKTREE_ID,
      repoId: REPO_ID,
      path: WORKTREE_PATH,
      hostId: 'ssh:host-a',
      instanceId: 'remote-1'
    })
    const race = setupOrphanStore({
      worktrees: [orphanRow],
      forgetLocalImpl: () =>
        new Promise((resolve) => {
          releaseForget = () => resolve({})
        })
    })
    const pending = race.store
      .getState()
      .removeWorktree({ id: WORKTREE_ID, executionHostId: null }, false, { mode: 'forget-local' })

    await vi.waitFor(() => expect(race.forgetLocal).toHaveBeenCalledTimes(1))
    race.store.setState({ worktreesByRepo: { [REPO_ID]: [orphanRow, remoteTwin] } })
    releaseForget()

    const result = await pending
    expect(result).toEqual({ ok: true })
    expect(race.cleanupVm).not.toHaveBeenCalled()
    expect(race.store.getState().worktreesByRepo[REPO_ID]).toEqual([remoteTwin])
    expect(race.store.getState().tabsByWorktree[WORKTREE_ID]).toHaveLength(1)
    expect(race.store.getState().activeWorktreeId).toBe(WORKTREE_ID)
  })
})
