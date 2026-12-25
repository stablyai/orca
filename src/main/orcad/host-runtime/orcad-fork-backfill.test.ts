import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { getAppEnvironment } from '../../../shared/app-lifecycle/app-environment'
import type * as LocalAgentCliPresence from '../../agent-hooks/installation/local-agent-cli-presence'
import type { BackendServiceCleanup } from '../../backend/service-composition'
import {
  closeTestStores,
  createStore,
  makeRepo,
  testState
} from '../../persistence/persistence-test-harness'
import { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { attachOrcadRuntimeServices } from './orcad-runtime-attachments'

const { hydrateAgentCliShellPath, probeRepoUpstream } = vi.hoisted(() => ({
  hydrateAgentCliShellPath: vi.fn<() => Promise<void>>(async () => undefined),
  probeRepoUpstream: vi.fn<
    (
      repoPath: string,
      connectionId?: string | null,
      options?: { signal?: AbortSignal },
      resolveParent?: boolean
    ) => Promise<{
      upstream: { owner: string; repo: string } | null | undefined
      origin: { owner: string; repo: string } | null
    }>
  >()
}))

vi.mock('../../agent-hooks/installation/local-agent-cli-presence', async (importOriginal) => {
  const actual = await importOriginal<typeof LocalAgentCliPresence>()
  return {
    ...actual,
    hydrateAgentCliShellPath
  }
})
vi.mock('../../github/client/fetch/repo-slug-upstream', () => ({ probeRepoUpstream }))

const cleanups: BackendServiceCleanup[] = []
const stores: ReturnType<typeof createStore>[] = []
const tempDirs: string[] = []

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).toReversed()) {
    await cleanup({ failed: false })
  }
  await Promise.allSettled(stores.splice(0).map((store) => store.flushFinalOrThrowAsync()))
  closeTestStores()
  vi.restoreAllMocks()
  hydrateAgentCliShellPath.mockReset()
  hydrateAgentCliShellPath.mockResolvedValue(undefined)
  probeRepoUpstream.mockReset()
  await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })))
})

async function createHeadlessHost(
  repos: ReturnType<typeof makeRepo>[],
  options?: { packaged?: boolean }
) {
  const userDataPath = await mkdtemp(join(tmpdir(), 'orcad-fork-backfill-'))
  tempDirs.push(userDataPath)
  testState.dir = userDataPath
  const store = createStore()
  stores.push(store)
  if (options?.packaged) {
    vi.spyOn(getAppEnvironment(), 'isPackaged').mockReturnValue(true)
  }
  for (const repo of repos) {
    store.addRepo(repo)
  }
  const runtime = new OrcaRuntimeService(store)
  const events: string[] = []
  const unsubscribe = runtime.onClientEvent((event) => {
    events.push(event.type)
  })
  cleanups.push(() => unsubscribe())
  const hostCleanups: BackendServiceCleanup[] = []
  const registerCleanup = (cleanup: BackendServiceCleanup): void => {
    hostCleanups.push(cleanup)
    cleanups.push(cleanup)
  }
  await attachOrcadRuntimeServices({
    runtime,
    store,
    userDataPath,
    registerCleanup,
    attachAccounts: () => {}
  })
  const stopHost = async (): Promise<void> => {
    for (const cleanup of hostCleanups.splice(0).toReversed()) {
      await cleanup({ failed: false })
    }
  }
  return { store, runtime, events, stopHost }
}

describe('headless orcad fork upstream backfill', () => {
  it('backfills legacy fork upstream and notifies paired clients without a window', async () => {
    probeRepoUpstream.mockResolvedValue({
      upstream: { owner: 'upstream-org', repo: 'app' },
      origin: { owner: 'fork-user', repo: 'app' }
    })
    const repo = makeRepo({ id: 'repo-1', path: '/srv/fork-app', kind: 'git' })
    const { store, events } = await createHeadlessHost([repo])

    await vi.waitFor(() => {
      expect(store.getRepo('repo-1')?.upstream).toEqual({
        owner: 'upstream-org',
        repo: 'app'
      })
    })
    expect(events).toContain('reposChanged')
  })

  it('aborts an in-flight probe, skips queued repos, and writes nothing after shutdown cleanup', async () => {
    const firstProbe = Promise.withResolvers<{
      upstream: { owner: string; repo: string } | null | undefined
      origin: { owner: string; repo: string } | null
    }>()
    let seenSignal: AbortSignal | undefined
    probeRepoUpstream.mockImplementation((_repoPath, _connectionId, options) => {
      seenSignal = options?.signal
      return firstProbe.promise
    })
    const repo1 = makeRepo({ id: 'repo-1', path: '/srv/fork-one', kind: 'git' })
    const repo2 = makeRepo({ id: 'repo-2', path: '/srv/fork-two', kind: 'git' })
    const { store, events, stopHost } = await createHeadlessHost([repo1, repo2])

    await vi.waitFor(() => {
      expect(probeRepoUpstream).toHaveBeenCalledTimes(1)
    })

    await stopHost()
    expect(seenSignal?.aborted).toBe(true)

    firstProbe.resolve({
      upstream: { owner: 'upstream-org', repo: 'one' },
      origin: { owner: 'fork-user', repo: 'one' }
    })
    await Promise.resolve()
    await Promise.resolve()

    expect(probeRepoUpstream).toHaveBeenCalledTimes(1)
    expect(store.getRepo('repo-1')?.upstream).toBeUndefined()
    expect(store.getRepo('repo-2')?.upstream).toBeUndefined()
    expect(events).not.toContain('reposChanged')
  })

  it('waits for login-shell PATH hydration before starting backfill on a packaged host', async () => {
    const pathHydration = Promise.withResolvers<void>()
    let pathReady = false
    hydrateAgentCliShellPath.mockImplementation(() =>
      pathHydration.promise.then(() => {
        pathReady = true
      })
    )
    probeRepoUpstream.mockImplementation(async () =>
      pathReady
        ? {
            upstream: { owner: 'upstream-org', repo: 'app' },
            origin: { owner: 'fork-user', repo: 'app' }
          }
        : { upstream: undefined, origin: null }
    )

    const repo = makeRepo({ id: 'repo-1', path: '/srv/fork-app', kind: 'git' })
    const { store } = await createHeadlessHost([repo], { packaged: true })

    await Promise.resolve()
    await Promise.resolve()
    expect(probeRepoUpstream).not.toHaveBeenCalled()

    pathHydration.resolve()
    await vi.waitFor(() => {
      expect(store.getRepo('repo-1')?.upstream).toEqual({
        owner: 'upstream-org',
        repo: 'app'
      })
    })
  })
})
