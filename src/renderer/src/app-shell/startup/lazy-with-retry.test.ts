import { afterEach, expect, it, vi } from 'vitest'
import { ORCA_RENDERER_UNLOAD_PREVENTED_EVENT } from '../../../../shared/app-lifecycle/shutdown/renderer-shutdown-events'
import { ORCA_APP_RESTART_ABORTED_EVENT } from '../../../../shared/updater/updater-renderer-events'
import { LazyChunkLoadError, loadLazyWithRetry } from './lazy-with-retry'

afterEach(() => {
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

function createRecoveryWindow() {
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
          })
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

it.each([
  ['an ownership-aware chunk that is still waiting', { canRecover: () => true }],
  ['a plain lazy chunk', {}]
])(
  'keeps the reload for %s contained while the first request was preparing',
  async (_name, secondOptions) => {
    const { load, ChunkError } = await freshLoader()
    const recoveryWindow = createRecoveryWindow()
    let firstNeeded = true

    const first = load(chunkFailure, { retries: 0, canRecover: () => firstNeeded })
    await vi.waitFor(() => expect(recoveryWindow.checkpointStarted).toHaveBeenCalledTimes(1))
    // An independent chunk fails meanwhile and is contained on the promise of that reload.
    await expect(load(chunkFailure, { retries: 0, ...secondOptions })).rejects.toBeInstanceOf(
      ChunkError
    )
    firstNeeded = false
    recoveryWindow.finishCheckpoint()
    await expect(first).rejects.toBeInstanceOf(ChunkError)

    expect(recoveryWindow.reload).toHaveBeenCalledTimes(1)
    expect(recoveryWindow.checkpointStarted).toHaveBeenCalledTimes(1)
  }
)

it('withdraws once every contained requester has left, and forgets them afterwards', async () => {
  const { load, ChunkError } = await freshLoader()
  const recoveryWindow = createRecoveryWindow()
  let firstNeeded = true
  let secondNeeded = true

  const first = load(chunkFailure, { retries: 0, canRecover: () => firstNeeded })
  await vi.waitFor(() => expect(recoveryWindow.checkpointStarted).toHaveBeenCalledTimes(1))
  await expect(
    load(chunkFailure, { retries: 0, canRecover: () => secondNeeded })
  ).rejects.toBeInstanceOf(ChunkError)
  firstNeeded = false
  secondNeeded = false
  recoveryWindow.finishCheckpoint()
  await expect(first).rejects.toBeInstanceOf(ChunkError)

  expect(recoveryWindow.reload).not.toHaveBeenCalled()
  expect(recoveryWindow.aborted).toHaveBeenCalledTimes(1)
  expect(recoveryWindow.storage.size).toBe(0)

  // A dependent of the settled request does not hold up a later, unrelated withdrawal.
  secondNeeded = true
  let laterNeeded = true
  const later = load(chunkFailure, { retries: 0, canRecover: () => laterNeeded })
  await vi.waitFor(() => expect(recoveryWindow.checkpointStarted).toHaveBeenCalledTimes(2))
  laterNeeded = false
  recoveryWindow.finishCheckpoint()
  await expect(later).rejects.toBeInstanceOf(ChunkError)
  expect(recoveryWindow.reload).not.toHaveBeenCalled()
})
