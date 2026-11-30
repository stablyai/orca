import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { GenerationStore, StagedGeneration } from '../generations/generation-store'
import type { UpdateClaim } from '../generations/generation-deferred-commits'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import type {
  MobileWebShellEffectTag,
  MobileWebShellSessionEvent
} from './mobile-web-shell-session-contract'
import { runShellEffect, type ShellEffectContext } from './mobile-web-shell-session-effects'
import { createShellPageDeadline } from './shell-page-deadline'
import type { MobileWebBundleManifestReply } from '../../transport/web-bundle/mobile-web-bundle-reply-schemas'

const fetchMobileWebBundle = vi.hoisted(() => vi.fn())
const runRpcOperation = vi.hoisted(() => vi.fn())
vi.mock('../../transport/web-bundle/mobile-web-bundle-fetch', () => ({ fetchMobileWebBundle }))
// Native file-system and runtime modules stay out of this runner-level test.
vi.mock('../generations/generation-store-file-system', () => ({
  generationDirectoryPath: (directory: string) => directory
}))
vi.mock('./mobile-web-shell-runtime', () => ({
  DOCUMENT_LOAD_DEADLINE_MS: 1,
  PAGE_READY_DEADLINE_MS: 1
}))
vi.mock('../../transport/rpc/rpc-operation', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../transport/rpc/rpc-operation')>()),
  runRpcOperation
}))

const BUILD_B = 'b'.repeat(64)
const opened: MobileWebBundleManifestReply = {
  chunkBytes: 1024,
  manifest: {
    schemaVersion: 1,
    buildId: BUILD_B,
    minCompatibleRuntimeProtocolVersion: 0,
    runtimeProtocolVersion: 1,
    pageVersion: 1,
    entrypoint: 'index.html',
    totalBytes: 1,
    assets: [
      { path: 'index.html', sha256: 'c'.repeat(64), byteLength: 1, contentType: 'text/html' }
    ]
  }
}
const staged: StagedGeneration = {
  hostKey: 'k',
  buildId: BUILD_B,
  directory: 'file:///tmp/b',
  manifest: opened.manifest
}

function fakeStore(claim: () => Promise<UpdateClaim>) {
  const deferCommit = vi.fn(async (_staged: StagedGeneration, _current?: () => boolean) => true)
  const store = {
    claimUpdate: vi.fn(claim),
    openReusableAssets: vi.fn(async () => undefined),
    stageGeneration: vi.fn(async () => staged),
    deferCommit,
    abortStagedGeneration: vi.fn(async () => {}),
    ackCommitIncident: vi.fn(),
    readShellGeneration: vi.fn(async () => ({ resolution: 'unresolved' as const }))
  }
  return { store, deferCommit }
}

function context(
  store: ReturnType<typeof fakeStore>['store'],
  overrides: Partial<ShellEffectContext> = {}
) {
  const events: MobileWebShellSessionEvent[] = []
  const current = { value: true }
  const value: ShellEffectContext = {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the effects under test call only the faked store methods.
    store: store as unknown as GenerationStore,
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: transport calls are mocked at the module boundary.
    client: {} as RpcClient,
    hostId: 'host-a',
    hostKey: 'k',
    runtime: {
      createStore: () => {
        throw new Error('unused')
      },
      mintSessionId: () => 's',
      claimSpareSessionId: async () => null,
      now: () => 0,
      setForegroundTimer: () => () => {}
    },
    flow: 2,
    startedAt: 0,
    downloads: new Set(),
    checkDownloads: new Set(),
    deadline: createShellPageDeadline(() => () => {}),
    manifest: { current: { tag: { check: 1 }, opened } },
    send: (event) => events.push(event),
    isCurrent: (_tag: MobileWebShellEffectTag) => current.value,
    ...overrides
  }
  return { value, events, current }
}

beforeEach(() => {
  fetchMobileWebBundle.mockReset()
  runRpcOperation.mockReset()
  fetchMobileWebBundle.mockResolvedValue({ manifest: opened.manifest, reused: [] })
})

describe('stage-update claim custody', () => {
  it('T-F2a / T-R3d: a claimed stage reads its check’s reply across a flow change, defers and reports staged', async () => {
    const release = vi.fn()
    const { store, deferCommit } = fakeStore(async () => ({ kind: 'claimed', release }))
    const run = context(store)
    await runShellEffect({ kind: 'stage-update', check: 1 }, run.value)
    expect(deferCommit).toHaveBeenCalledWith(staged, expect.any(Function))
    expect(run.events).toEqual([{ type: 'update-staged', check: 1, buildId: BUILD_B }])
    expect(release).toHaveBeenCalledTimes(1)
    expect(run.value.checkDownloads.size).toBe(0)
    expect(run.value.manifest.current).toBeNull()
  })

  it('T-F2a: already-staged and refused end the check without fetching', async () => {
    for (const kind of ['already-staged', 'refused'] as const) {
      const { store } = fakeStore(async () => ({ kind }))
      const run = context(store)
      await runShellEffect({ kind: 'stage-update', check: 1 }, run.value)
      expect(run.events).toEqual([{ type: 'update-claim', check: 1, result: kind }])
      expect(fetchMobileWebBundle).not.toHaveBeenCalled()
    }
  })

  it('T-D37a / T-D25c: a rejected claim leaves custody and ends the check with one unrecognised-error', async () => {
    const { store } = fakeStore(async () => {
      throw new Error('claim exploded')
    })
    const run = context(store)
    await runShellEffect({ kind: 'stage-update', check: 1 }, run.value)
    expect(run.value.checkDownloads.size).toBe(0)
    expect(run.events).toEqual([
      { type: 'download-failed', check: 1, cause: { reason: 'unrecognised-error', hostCode: null } }
    ])
  })

  it('T-D37a / T-D25b: a check that ended while its claim waited is silent for every outcome and releases', async () => {
    for (const kind of ['claimed', 'already-staged', 'refused'] as const) {
      const release = vi.fn()
      let resolve: (claim: UpdateClaim) => void = () => {}
      const { store } = fakeStore(() => new Promise<UpdateClaim>((settle) => (resolve = settle)))
      const run = context(store)
      const pending = runShellEffect({ kind: 'stage-update', check: 1 }, run.value)
      await Promise.resolve()
      run.current.value = false
      resolve(kind === 'claimed' ? { kind, release } : { kind })
      await pending
      expect(run.events).toEqual([])
      expect(release).toHaveBeenCalledTimes(kind === 'claimed' ? 1 : 0)
    }
  })

  it('T-F2d / T-F2e: aborting the check’s controllers silences the stage', async () => {
    const release = vi.fn()
    const { store, deferCommit } = fakeStore(async () => ({ kind: 'claimed', release }))
    const run = context(store)
    fetchMobileWebBundle.mockImplementation(async () => {
      run.value.checkDownloads.forEach((controller) => controller.abort())
      return { manifest: opened.manifest, reused: [] }
    })
    await runShellEffect({ kind: 'stage-update', check: 1 }, run.value)
    expect(deferCommit).not.toHaveBeenCalled()
    expect(run.events).toEqual([])
    expect(release).toHaveBeenCalledTimes(1)
  })

  it('a stage that turns stale after staging is aborted, not deferred', async () => {
    const { store, deferCommit } = fakeStore(async () => ({ kind: 'claimed', release: () => {} }))
    const run = context(store)
    store.stageGeneration.mockImplementation(async () => {
      run.current.value = false
      return staged
    })
    await runShellEffect({ kind: 'stage-update', check: 1 }, run.value)
    expect(deferCommit).not.toHaveBeenCalled()
    expect(store.abortStagedGeneration).toHaveBeenCalledWith(staged)
    expect(run.events).toEqual([])
  })
})

describe('C2-1: deferred custody before success', () => {
  for (const kept of [true, false]) {
    it(`waits for the queued deferral before ${kept ? 'reporting staged' : 'staying silent'} and releasing`, async () => {
      const release = vi.fn()
      const { store, deferCommit } = fakeStore(async () => ({ kind: 'claimed', release }))
      let settle: (value: boolean) => void = () => {}
      deferCommit.mockImplementation(() => new Promise<boolean>((resolve) => (settle = resolve)))
      const run = context(store)
      const pending = runShellEffect({ kind: 'stage-update', check: 1 }, run.value)
      for (let index = 0; index < 10 && deferCommit.mock.calls.length === 0; index += 1) {
        await Promise.resolve()
      }
      expect(deferCommit).toHaveBeenCalledTimes(1)
      expect(run.events).toEqual([])
      expect(release).not.toHaveBeenCalled()
      // The queued step reads currentness when it runs, not when it was queued.
      const current = deferCommit.mock.calls[0]?.[1]
      expect(current?.()).toBe(true)
      run.current.value = false
      expect(current?.()).toBe(false)
      settle(kept)
      await pending
      expect(run.events).toEqual(
        kept ? [{ type: 'update-staged', check: 1, buildId: BUILD_B }] : []
      )
      expect(release).toHaveBeenCalledTimes(1)
    })
  }
})

describe('C3-2: a deferral that rejects for a current check', () => {
  it('releases the claim and reports the local save failure, never staged', async () => {
    const release = vi.fn()
    const { store, deferCommit } = fakeStore(async () => ({ kind: 'claimed', release }))
    deferCommit.mockRejectedValue(new Error('simulated existence read failure'))
    const run = context(store)
    await runShellEffect({ kind: 'stage-update', check: 1 }, run.value)
    expect(run.events).toEqual([
      { type: 'download-failed', check: 1, cause: { reason: 'cache-write-failed', hostCode: null } }
    ])
    expect(release).toHaveBeenCalledTimes(1)
  })
})

describe('manifest reads', () => {
  it('T-D25a: a reply that is no longer current is not kept', async () => {
    const { store } = fakeStore(async () => ({ kind: 'refused' }))
    const run = context(store, { manifest: { current: null } })
    runRpcOperation.mockImplementation(async () => {
      run.current.value = false
      return opened
    })
    await runShellEffect({ kind: 'read-manifest', check: 3 }, run.value)
    expect(run.value.manifest.current).toBeNull()
    expect(run.events[0]).toMatchObject({ type: 'manifest-read', check: 3 })
  })

  it('keeps a current check reply under its check tag, and tags a failure with the check', async () => {
    const { store } = fakeStore(async () => ({ kind: 'refused' }))
    const run = context(store, { manifest: { current: null } })
    runRpcOperation.mockResolvedValueOnce(opened)
    await runShellEffect({ kind: 'read-manifest', check: 3 }, run.value)
    expect(run.value.manifest.current).toMatchObject({ tag: { check: 3 } })
    runRpcOperation.mockRejectedValueOnce(new Error('boom'))
    await runShellEffect({ kind: 'read-manifest', check: 4 }, run.value)
    expect(run.events.at(-1)).toMatchObject({ type: 'download-failed', check: 4 })
  })
})

describe('cache reads and acknowledgement', () => {
  it('passes an unresolved shell read through without an incident, and acks by id', async () => {
    const { store } = fakeStore(async () => ({ kind: 'refused' }))
    const run = context(store)
    await runShellEffect({ kind: 'open-cache' }, run.value)
    expect(run.events).toEqual([
      { type: 'cache-read', flow: 2, generation: null, incident: null, resolution: 'unresolved' }
    ])
    expect(store.readShellGeneration).toHaveBeenCalledWith('host-a')
    await runShellEffect({ kind: 'ack-commit-incident', id: 9 }, run.value)
    expect(store.ackCommitIncident).toHaveBeenCalledWith('k', 9)
  })
})
