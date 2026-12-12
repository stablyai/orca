import { afterEach, expect, it, vi, type Mock } from 'vitest'
import { ORCA_RENDERER_UNLOAD_PREVENTED_EVENT } from '../../../../shared/app-lifecycle/shutdown/renderer-shutdown-events'
import { ORCA_APP_RESTART_ABORTED_EVENT } from '../../../../shared/updater/updater-renderer-events'
import {
  isIntentionalAppRestartInProgress,
  registerUpdaterBeforeUnloadBypass
} from '../updates/updater-beforeunload'
import { RELOAD_SETTLE_GRACE_MS } from './lazy-chunk-recovery-reload'
import { LazyChunkLoadError, loadLazyWithRetry } from './lazy-with-retry'
import type { ChunkRequest, createSharedChunkLoad } from './shared-chunk-load'

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

it('contains an exhausted load without reloading once its caller no longer needs the chunk', async () => {
  const setItem = vi.fn()
  const reload = vi.fn()
  vi.stubGlobal('window', {
    sessionStorage: { getItem: () => null, setItem, removeItem: vi.fn() },
    location: { reload }
  })
  const factory = vi.fn(() =>
    Promise.reject(new TypeError('Failed to fetch dynamically imported module: /assets/x.js'))
  )

  await expect(
    loadLazyWithRetry(factory, { retries: 1, baseDelayMs: 0, canRecover: () => false })
  ).rejects.toBeInstanceOf(LazyChunkLoadError)

  expect(factory).toHaveBeenCalledTimes(2)
  // The document's one reload attempt stays available to a caller that still needs its chunk.
  expect(setItem).not.toHaveBeenCalled()
  expect(reload).not.toHaveBeenCalled()
})

it('contains Vite CSS preload failures from replaced app.asar bundles as LazyChunkLoadError', async () => {
  vi.stubGlobal('window', {
    sessionStorage: { getItem: () => null, setItem: vi.fn(), removeItem: vi.fn() },
    location: { reload: vi.fn() }
  })
  const cssPreloadFailure = (): Promise<never> =>
    Promise.reject(
      new Error(
        'Unable to preload CSS for file:///Applications/Orca.app/Contents/Resources/app.asar/out/renderer/assets/foo.css'
      )
    )

  await expect(
    loadLazyWithRetry(cssPreloadFailure, { retries: 0, canRecover: () => false })
  ).rejects.toBeInstanceOf(LazyChunkLoadError)
})

function createRecoveryWindow(appOverrides: Record<string, unknown> = {}) {
  const storage = new Map<string, string>()
  let finishCheckpoint: () => void = () => undefined
  const win = new EventTarget()
  const aborted = vi.fn()
  win.addEventListener(ORCA_APP_RESTART_ABORTED_EVENT, aborted)
  // Refuse navigation the way a vetoed beforeunload does, so the request settles without a grace wait.
  const reload = vi.fn(() => win.dispatchEvent(new Event(ORCA_RENDERER_UNLOAD_PREVENTED_EVENT)))
  const checkpointStarted = vi.fn()
  Object.assign(win, {
    sessionStorage: {
      getItem: (key: string) => storage.get(key) ?? null,
      setItem: (key: string, value: string) => void storage.set(key, value),
      removeItem: (key: string) => void storage.delete(key)
    },
    location: { reload },
    api: {
      app: {
        awaitBeforeUnloadCheckpoint: () =>
          new Promise<void>((resolve) => {
            checkpointStarted()
            finishCheckpoint = resolve
          }),
        ...appOverrides
      }
    }
  })
  vi.stubGlobal('window', win)
  return { storage, reload, aborted, checkpointStarted, finishCheckpoint: () => finishCheckpoint() }
}

const chunkFailure = (): Promise<never> =>
  Promise.reject(new TypeError('Failed to fetch dynamically imported module: /assets/x.js'))

async function freshLoader(): Promise<{
  load: typeof loadLazyWithRetry
  ChunkError: typeof LazyChunkLoadError
}> {
  // The per-document reload budget is module state; each case starts from a new document.
  vi.resetModules()
  const fresh = await import('./lazy-with-retry')
  return { load: fresh.loadLazyWithRetry, ChunkError: fresh.LazyChunkLoadError }
}

it('skips the reload when the last requester leaves while restart preparation is pending', async () => {
  const { load, ChunkError } = await freshLoader()
  const recoveryWindow = createRecoveryWindow()

  for (let attempt = 0; attempt < 2; attempt += 1) {
    let needed = true
    const pending = load(chunkFailure, { retries: 0, canRecover: () => needed })
    await vi.waitFor(() =>
      expect(recoveryWindow.checkpointStarted).toHaveBeenCalledTimes(attempt + 1)
    )
    // Ownership was confirmed before preparation; the sole requester leaves before it finishes.
    needed = false
    recoveryWindow.finishCheckpoint()
    await expect(pending).rejects.toBeInstanceOf(ChunkError)
  }

  expect(recoveryWindow.reload).not.toHaveBeenCalled()
  // Restart state is unwound and the session guard cleared for a later requester.
  expect(recoveryWindow.aborted).toHaveBeenCalledTimes(2)
  expect(recoveryWindow.storage.size).toBe(0)

  // Withdrawn attempts do not spend the per-document reload budget.
  const pending = load(chunkFailure, { retries: 0, canRecover: () => true })
  await vi.waitFor(() => expect(recoveryWindow.checkpointStarted).toHaveBeenCalledTimes(3))
  recoveryWindow.finishCheckpoint()
  await expect(pending).rejects.toBeInstanceOf(ChunkError)
  expect(recoveryWindow.reload).toHaveBeenCalledTimes(1)
})

it('still reloads when a requester remains after restart preparation finishes', async () => {
  const { load, ChunkError } = await freshLoader()
  const recoveryWindow = createRecoveryWindow()
  const requesters = new Set(['first', 'second'])
  let preparationFinished = false
  let checksAfterPreparation = 0
  const canRecover = (): boolean => {
    if (preparationFinished) {
      checksAfterPreparation += 1
    }
    return requesters.size > 0
  }

  const pending = load(chunkFailure, { retries: 0, canRecover })
  await vi.waitFor(() => expect(recoveryWindow.checkpointStarted).toHaveBeenCalledTimes(1))
  requesters.delete('first')
  preparationFinished = true
  recoveryWindow.finishCheckpoint()
  await expect(pending).rejects.toBeInstanceOf(ChunkError)

  // Ownership is read again once preparation ends, and the remaining requester keeps the reload.
  expect(checksAfterPreparation).toBe(1)
  expect(recoveryWindow.reload).toHaveBeenCalledTimes(1)
  expect(recoveryWindow.aborted).toHaveBeenCalledTimes(1)
})

it('restarts the app instead of reloading once the installed bundle was replaced', async () => {
  const { load, ChunkError } = await freshLoader()
  // Main quits after restart() resolves; a close guard vetoing that quit settles the request.
  const restart = vi.fn(async () => {
    setTimeout(() => window.dispatchEvent(new Event(ORCA_RENDERER_UNLOAD_PREVENTED_EVENT)))
  })
  const recoveryWindow = createRecoveryWindow({
    isInstalledBundleReplaced: async () => true,
    restart
  })

  await expect(load(chunkFailure, { retries: 0 })).rejects.toBeInstanceOf(ChunkError)

  // A reload would boot the new build's renderer against this old main process.
  expect(restart).toHaveBeenCalledTimes(1)
  expect(recoveryWindow.reload).not.toHaveBeenCalled()
})

it('does not restart once the last requester left while the bundle check was pending', async () => {
  const { load, ChunkError } = await freshLoader()
  const restart = vi.fn(async () => undefined)
  let needed = true
  const recoveryWindow = createRecoveryWindow({
    isInstalledBundleReplaced: async () => {
      needed = false
      return true
    },
    restart
  })

  await expect(load(chunkFailure, { retries: 0, canRecover: () => needed })).rejects.toBeInstanceOf(
    ChunkError
  )

  expect(restart).not.toHaveBeenCalled()
  expect(recoveryWindow.reload).not.toHaveBeenCalled()
})

it('does not fall back to a reload when the restart backup or checkpoint refused', async () => {
  const { load, ChunkError } = await freshLoader()
  const recoveryWindow = createRecoveryWindow({
    isInstalledBundleReplaced: async () => true,
    restart: async () => {
      throw new Error('checkpoint failed')
    }
  })

  await expect(load(chunkFailure, { retries: 0 })).rejects.toBeInstanceOf(ChunkError)

  expect(recoveryWindow.reload).not.toHaveBeenCalled()
})

it('restarts instead of reloading when the bundle is replaced while the checkpoint is pending', async () => {
  const { load, ChunkError } = await freshLoader()
  let replaced = false
  let restartLatchDuringRestartCall: boolean | undefined
  const isInstalledBundleReplaced = vi.fn(async () => replaced)
  const restart = vi.fn(async () => {
    restartLatchDuringRestartCall = isIntentionalAppRestartInProgress()
    setTimeout(() => window.dispatchEvent(new Event(ORCA_RENDERER_UNLOAD_PREVENTED_EVENT)))
  })
  const recoveryWindow = createRecoveryWindow({
    isInstalledBundleReplaced,
    restart
  })
  const stopBypass = registerUpdaterBeforeUnloadBypass()
  try {
    const pending = load(chunkFailure, { retries: 0 })
    await vi.waitFor(() => expect(recoveryWindow.checkpointStarted).toHaveBeenCalledTimes(1))
    expect(isIntentionalAppRestartInProgress()).toBe(true)
    replaced = true
    recoveryWindow.finishCheckpoint()

    await expect(pending).rejects.toBeInstanceOf(ChunkError)
    expect(isInstalledBundleReplaced).toHaveBeenCalledTimes(2)
    expect(restart).toHaveBeenCalledTimes(1)
    expect(restartLatchDuringRestartCall).toBe(false)
    expect(recoveryWindow.aborted).toHaveBeenCalledTimes(1)
    expect(recoveryWindow.reload).not.toHaveBeenCalled()
  } finally {
    stopBypass()
  }
})

it('restarts when the bundle is replaced after an earlier reload already landed in this session', async () => {
  const { load, ChunkError } = await freshLoader()
  const isInstalledBundleReplaced = vi.fn(async () => true)
  const restart = vi.fn(async () => {
    setTimeout(() => window.dispatchEvent(new Event(ORCA_RENDERER_UNLOAD_PREVENTED_EVENT)))
  })
  const recoveryWindow = createRecoveryWindow({
    isInstalledBundleReplaced,
    restart
  })
  recoveryWindow.storage.set('orca:lazy-chunk-reload-attempted', 'prior-document')

  await expect(load(chunkFailure, { retries: 0 })).rejects.toBeInstanceOf(ChunkError)

  expect(isInstalledBundleReplaced).toHaveBeenCalledTimes(1)
  expect(restart).toHaveBeenCalledTimes(1)
  expect(recoveryWindow.reload).not.toHaveBeenCalled()
})

it('contains chunk evaluation ReferenceErrors once bundle replacement is confirmed without masking genuine ones', async () => {
  const referenceFailure = (): Promise<never> =>
    Promise.reject(new ReferenceError('staleExport is not defined'))

  // Bundle replaced + restart vetoed: chunk ReferenceError must be contained as LazyChunkLoadError.
  {
    const { load, ChunkError } = await freshLoader()
    const recoveryWindow = createRecoveryWindow({
      isInstalledBundleReplaced: async () => true,
      restart: async () => {
        throw new Error('checkpoint failed')
      }
    })
    recoveryWindow.storage.set('orca:lazy-chunk-reload-attempted', 'prior-document')

    await expect(load(referenceFailure, { retries: 0 })).rejects.toBeInstanceOf(ChunkError)
  }

  // Bundle NOT replaced: genuine application ReferenceError must still escape uncontained.
  {
    const { load } = await freshLoader()
    const recoveryWindow = createRecoveryWindow({
      isInstalledBundleReplaced: async () => false
    })
    recoveryWindow.storage.set('orca:lazy-chunk-reload-attempted', 'prior-document')

    await expect(load(referenceFailure, { retries: 0 })).rejects.toBeInstanceOf(ReferenceError)
  }
})

it('bounds retries to two restart attempts and does not loop after refusals in a reload-landed session', async () => {
  const { load, ChunkError } = await freshLoader()
  const restart = vi.fn(async () => {
    throw new Error('checkpoint failed')
  })
  const recoveryWindow = createRecoveryWindow({
    isInstalledBundleReplaced: async () => true,
    restart
  })
  recoveryWindow.storage.set('orca:lazy-chunk-reload-attempted', 'prior-document')

  await expect(load(chunkFailure, { retries: 0 })).rejects.toBeInstanceOf(ChunkError)
  await expect(load(chunkFailure, { retries: 0 })).rejects.toBeInstanceOf(ChunkError)
  await expect(load(chunkFailure, { retries: 0 })).rejects.toBeInstanceOf(ChunkError)
  await expect(load(chunkFailure, { retries: 0 })).rejects.toBeInstanceOf(ChunkError)

  expect(restart).toHaveBeenCalledTimes(2)
  expect(recoveryWindow.reload).not.toHaveBeenCalled()
})

it('does not mask a pre-replacement ReferenceError if the bundle is replaced mid-checkpoint', async () => {
  const { load } = await freshLoader()
  let replaced = false
  const restart = vi.fn(async () => {
    throw new Error('checkpoint failed')
  })
  const recoveryWindow = createRecoveryWindow({
    isInstalledBundleReplaced: async () => replaced,
    restart
  })

  const pending = load(() => Promise.reject(new ReferenceError('genuine bug')), { retries: 0 })
  await vi.waitFor(() => expect(recoveryWindow.checkpointStarted).toHaveBeenCalledTimes(1))
  replaced = true
  recoveryWindow.finishCheckpoint()

  await expect(pending).rejects.toBeInstanceOf(ReferenceError)
  expect(restart).toHaveBeenCalledTimes(1)
  expect(recoveryWindow.reload).not.toHaveBeenCalled()
})

it('coalesces concurrent reload-landed failures into a single restart attempt', async () => {
  const { load, ChunkError } = await freshLoader()
  let resolveReplaced: (replaced: boolean) => void = () => undefined
  const isInstalledBundleReplaced = vi.fn(
    () =>
      new Promise<boolean>((resolve) => {
        resolveReplaced = resolve
      })
  )
  const restart = vi.fn(async () => {
    throw new Error('checkpoint failed')
  })
  const recoveryWindow = createRecoveryWindow({
    isInstalledBundleReplaced,
    restart
  })
  recoveryWindow.storage.set('orca:lazy-chunk-reload-attempted', 'prior-document')

  const first = load(chunkFailure, { retries: 0 })
  const second = load(() => Promise.reject(new ReferenceError('staleExport is not defined')), {
    retries: 0
  })
  await vi.waitFor(() => expect(isInstalledBundleReplaced).toHaveBeenCalledTimes(1))
  resolveReplaced(true)

  await expect(first).rejects.toBeInstanceOf(ChunkError)
  await expect(second).rejects.toBeInstanceOf(ChunkError)
  expect(restart).toHaveBeenCalledTimes(1)
})

const LoadedChunk = (): null => null

async function freshSharedChunkLoad(): Promise<
  Awaited<ReturnType<typeof freshLoader>> & {
    createSharedChunkLoad: typeof createSharedChunkLoad
  }
> {
  const loader = await freshLoader()
  const fresh = await import('./shared-chunk-load')
  return { ...loader, createSharedChunkLoad: fresh.createSharedChunkLoad }
}

/** Fails until `available` is set, as a chunk does until its asset can be fetched again. */
function flakyChunk(): { factory: Mock<() => Promise<{ default: typeof LoadedChunk }>> } & {
  available: boolean
} {
  const chunk = {
    available: false,
    factory: vi.fn(() =>
      chunk.available ? Promise.resolve({ default: LoadedChunk }) : chunkFailure()
    )
  }
  return chunk
}

// Shared loads use the default retries: attempts at 0, 250 and 750 ms.
const DEFAULT_BACKOFF_MS = 750

/** Fake only the loader's timers, so backoff and wait bounds advance without real time. */
function useFakeLoaderClock(): void {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
}

/** Ask the way the toast hosts do: hold the shared load until it settles, then release it. */
function askLikeToastHost<T>(request: ChunkRequest<T>): Promise<{ default: T }> {
  return request.loaded.finally(request.release)
}

async function startFirstRecovery(
  load: typeof loadLazyWithRetry,
  recoveryWindow: ReturnType<typeof createRecoveryWindow>
): Promise<{ first: Promise<unknown>; release: () => void }> {
  let needed = true
  const first = load(chunkFailure, { retries: 0, canRecover: () => needed })
  await vi.waitFor(() => expect(recoveryWindow.checkpointStarted).toHaveBeenCalledTimes(1))
  return { first, release: () => void (needed = false) }
}

it('gives a shared-load failure contained during preparation its own reload once the first owner leaves', async () => {
  useFakeLoaderClock()
  const { load, ChunkError, createSharedChunkLoad } = await freshSharedChunkLoad()
  const recoveryWindow = createRecoveryWindow()
  const firstOwner = await startFirstRecovery(load, recoveryWindow)
  const second = flakyChunk()
  const secondShown = askLikeToastHost(createSharedChunkLoad(second.factory, 'second')())
  // The second chunk spends its retries and waits on the in-flight reload, still holding its asker.
  await vi.advanceTimersByTimeAsync(DEFAULT_BACKOFF_MS)
  expect(second.factory).toHaveBeenCalledTimes(3)

  firstOwner.release()
  recoveryWindow.finishCheckpoint()
  await expect(firstOwner.first).rejects.toBeInstanceOf(ChunkError)
  await vi.advanceTimersByTimeAsync(DEFAULT_BACKOFF_MS)
  expect(second.factory).toHaveBeenCalledTimes(6)
  await vi.waitFor(() => expect(recoveryWindow.checkpointStarted).toHaveBeenCalledTimes(2))
  recoveryWindow.finishCheckpoint()

  await expect(secondShown).rejects.toBeInstanceOf(ChunkError)
  expect(recoveryWindow.reload).toHaveBeenCalledTimes(1)
})

it('gives a plain lazy failure contained during preparation its own reload once the first owner leaves', async () => {
  const { load, ChunkError } = await freshLoader()
  const recoveryWindow = createRecoveryWindow()
  const firstOwner = await startFirstRecovery(load, recoveryWindow)
  const second = load(chunkFailure, { retries: 0 })

  firstOwner.release()
  recoveryWindow.finishCheckpoint()
  await expect(firstOwner.first).rejects.toBeInstanceOf(ChunkError)
  await vi.waitFor(() => expect(recoveryWindow.checkpointStarted).toHaveBeenCalledTimes(2))
  recoveryWindow.finishCheckpoint()

  await expect(second).rejects.toBeInstanceOf(ChunkError)
  expect(recoveryWindow.reload).toHaveBeenCalledTimes(1)
})

it('loads a waiting chunk without reloading when it succeeds on its own try', async () => {
  useFakeLoaderClock()
  const { load, ChunkError, createSharedChunkLoad } = await freshSharedChunkLoad()
  const recoveryWindow = createRecoveryWindow()
  const firstOwner = await startFirstRecovery(load, recoveryWindow)
  const second = flakyChunk()
  const secondShown = askLikeToastHost(createSharedChunkLoad(second.factory, 'second')())
  await vi.advanceTimersByTimeAsync(DEFAULT_BACKOFF_MS)
  expect(second.factory).toHaveBeenCalledTimes(3)

  second.available = true
  firstOwner.release()
  recoveryWindow.finishCheckpoint()
  await expect(firstOwner.first).rejects.toBeInstanceOf(ChunkError)

  await expect(secondShown).resolves.toEqual({ default: LoadedChunk })
  expect(recoveryWindow.reload).not.toHaveBeenCalled()
  expect(recoveryWindow.checkpointStarted).toHaveBeenCalledTimes(1)
  // The bound on the settled wait was cleared rather than left to fire.
  expect(vi.getTimerCount()).toBe(0)
})

it('stays withdrawn when the waiting chunk is released too', async () => {
  useFakeLoaderClock()
  const { load, ChunkError, createSharedChunkLoad } = await freshSharedChunkLoad()
  const recoveryWindow = createRecoveryWindow()
  const firstOwner = await startFirstRecovery(load, recoveryWindow)
  const second = flakyChunk()
  const secondRequest = createSharedChunkLoad(second.factory, 'second')()
  await vi.advanceTimersByTimeAsync(DEFAULT_BACKOFF_MS)
  expect(second.factory).toHaveBeenCalledTimes(3)

  // The host hides the toast before the chunk arrives, then the first owner leaves too.
  secondRequest.release()
  firstOwner.release()
  recoveryWindow.finishCheckpoint()

  await expect(firstOwner.first).rejects.toBeInstanceOf(ChunkError)
  await expect(secondRequest.loaded).rejects.toBeInstanceOf(ChunkError)
  expect(recoveryWindow.reload).not.toHaveBeenCalled()
  expect(second.factory).toHaveBeenCalledTimes(3)
  expect(recoveryWindow.storage.size).toBe(0)
})

it('gives a failure that lands while a withdrawn request is still unwinding its own reload', async () => {
  const { load, ChunkError } = await freshLoader()
  const recoveryWindow = createRecoveryWindow()
  const firstOwner = await startFirstRecovery(load, recoveryWindow)
  let failSecond: (error: Error) => void = () => undefined
  const secondFactory = vi
    .fn<() => Promise<{ default: typeof LoadedChunk }>>()
    .mockImplementationOnce(
      () =>
        new Promise((_resolve, reject) => {
          failSecond = reject
        })
    )
    .mockImplementation(chunkFailure)
  const second = load(secondFactory, { retries: 0, canRecover: () => true })
  // Fail the second chunk after the withdrawal decision, before the first loader unwinds.
  window.addEventListener(
    ORCA_APP_RESTART_ABORTED_EVENT,
    () => failSecond(new TypeError('Failed to fetch dynamically imported module: /assets/y.js')),
    { once: true }
  )

  firstOwner.release()
  recoveryWindow.finishCheckpoint()
  await expect(firstOwner.first).rejects.toBeInstanceOf(ChunkError)
  await vi.waitFor(() => expect(recoveryWindow.checkpointStarted).toHaveBeenCalledTimes(2))
  recoveryWindow.finishCheckpoint()

  await expect(second).rejects.toBeInstanceOf(ChunkError)
  expect(recoveryWindow.reload).toHaveBeenCalledTimes(1)
})

it('releases a waiting failure into contained handling when the first attempt never settles', async () => {
  useFakeLoaderClock()
  const { load, ChunkError } = await freshLoader()
  const recoveryWindow = createRecoveryWindow()
  // The first attempt stalls in preparation, as behind an editor backup that never settles.
  const firstOwner = await startFirstRecovery(load, recoveryWindow)
  const contained = vi.fn()
  const second = load(chunkFailure, { retries: 0 })
  second.catch(contained)

  await vi.advanceTimersByTimeAsync(RELOAD_SETTLE_GRACE_MS - 1)
  expect(contained).not.toHaveBeenCalled()
  await vi.advanceTimersByTimeAsync(1)
  await expect(second).rejects.toBeInstanceOf(ChunkError)
  expect(recoveryWindow.reload).not.toHaveBeenCalled()

  // A late completion navigates only for the first attempt's own requester, and it has left.
  firstOwner.release()
  recoveryWindow.finishCheckpoint()
  await expect(firstOwner.first).rejects.toBeInstanceOf(ChunkError)
  expect(recoveryWindow.reload).not.toHaveBeenCalled()
})
