// @vitest-environment happy-dom
import { Activity, Component, createElement, type ReactNode } from 'react'
import { createRoot } from 'react-dom/client'
import { jsx } from 'react/jsx-runtime'
import { act, cleanup, render } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { ORCA_RENDERER_UNLOAD_PREVENTED_EVENT } from '../../../../shared/app-lifecycle/shutdown/renderer-shutdown-events'
import { ORCA_APP_RESTART_ABORTED_EVENT } from '../../../../shared/updater/updater-renderer-events'
import { lazyWithPreload, type LazyChunkLoadError, type loadLazyWithRetry } from './lazy-with-retry'

const RELOAD_GUARD_KEY = `orca:lazy-chunk-reload-attempted:${ORCA_BUILD_COMMIT}`

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  vi.useRealTimers()
  vi.unstubAllGlobals()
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

it('bounds retries to two restart attempts and does not loop after refusals in a reload-landed session', async () => {
  const { load, ChunkError } = await freshLoader()
  const restart = vi.fn(async () => {
    throw new Error('checkpoint failed')
  })
  const recoveryWindow = createRecoveryWindow({
    isInstalledBundleReplaced: async () => true,
    restart
  })
  recoveryWindow.storage.set(RELOAD_GUARD_KEY, 'prior-document')

  await expect(load(chunkFailure, { retries: 0 })).rejects.toBeInstanceOf(ChunkError)
  await expect(load(chunkFailure, { retries: 0 })).rejects.toBeInstanceOf(ChunkError)
  await expect(load(chunkFailure, { retries: 0 })).rejects.toBeInstanceOf(ChunkError)
  await expect(load(chunkFailure, { retries: 0 })).rejects.toBeInstanceOf(ChunkError)

  expect(restart).toHaveBeenCalledTimes(2)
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
  recoveryWindow.storage.set(RELOAD_GUARD_KEY, 'prior-document')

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

const LoadedView = ({ label }: { label: string }) => createElement('div', null, label)

class RetryBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  override state = { failed: false }

  static getDerivedStateFromError(): { failed: boolean } {
    return { failed: true }
  }

  override render(): ReactNode {
    return this.state.failed
      ? createElement('button', { onClick: () => this.setState({ failed: false }) }, 'Retry')
      : this.props.children
  }
}

it('keeps a withdrawn recovery for the next live load and spends it once across shared mounts', async () => {
  vi.resetModules()
  const { lazyWithLocalRetry } = await import('./lazy-with-retry')
  vi.useFakeTimers()
  vi.stubGlobal('api', {
    app: {
      isInstalledBundleReplaced: async () => true,
      restart: async () => {
        throw new Error('checkpoint refused')
      }
    }
  })
  const Lazy = lazyWithLocalRetry<typeof LoadedView>(chunkFailure, { keepRecoveryOnUnmount: true })
  const mount = () =>
    render(
      createElement(RetryBoundary, null, createElement(Lazy, { label: 'shared', fallback: null }))
    )
  const settle = async () => {
    await act(async () => {
      await vi.runAllTimersAsync()
      await Lazy.getPending()
    })
  }

  const key = 'orca:lazy-chunk-restart-attempted'
  try {
    const first = mount()
    const second = mount()
    first.unmount()
    second.unmount()
    await settle()
    expect(sessionStorage.getItem(key)).toBeNull()

    const remaining = mount()
    mount().unmount()
    await settle()
    expect(sessionStorage.getItem(key)).toBe('1')
    remaining.unmount()

    mount()
    await settle()
    expect(sessionStorage.getItem(key)).toBe('1')
  } finally {
    sessionStorage.removeItem(key)
  }
})

it('reveals WithFallback right after a short import resolves without a 300 ms Suspense hold', async () => {
  let resolveImport!: (mod: { default: typeof LoadedView }) => void
  const Lazy = lazyWithPreload(
    () =>
      new Promise<{ default: typeof LoadedView }>((resolve) => {
        resolveImport = resolve
      }),
    { retries: 0, canRecover: () => false }
  )

  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', false)
  const container = document.createElement('div')
  document.body.appendChild(container)
  const root = createRoot(container)
  try {
    root.render(
      createElement(Lazy.WithFallback, {
        fallback: createElement('span', null, 'loading'),
        label: 'ready'
      })
    )
    await vi.waitFor(() => expect(container.textContent).toBe('loading'), { interval: 5 })
    const start = performance.now()
    setTimeout(() => resolveImport({ default: LoadedView }), 30)
    await vi.waitFor(() => expect(container.textContent).toBe('ready'), { interval: 5 })
    expect(performance.now() - start).toBeLessThan(200)
  } finally {
    root.unmount()
    container.remove()
  }
})

it('does not accumulate promise handlers across hide/reveal cycles and recovers after hidden failure and Retry', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => undefined)

  let resolvePending!: (mod: { default: typeof LoadedView }) => void
  const pendingFactory = vi.fn(
    () =>
      new Promise<{ default: typeof LoadedView }>((resolve) => {
        resolvePending = resolve
      })
  )
  const PendingLazy = lazyWithPreload(pendingFactory, { retries: 0, canRecover: () => false })
  const fallback = createElement('span', null, 'loading')
  const renderActivity = (Lazy: typeof PendingLazy, mode: 'visible' | 'hidden', label: string) =>
    jsx(Activity, {
      mode,
      children: createElement(Lazy.WithFallback, { fallback, label })
    })

  const view = render(renderActivity(PendingLazy, 'visible', 'first'))
  const pending = PendingLazy.WithFallback.getPending()
  if (!pending) {
    throw new Error('expected pending promise')
  }
  const thenSpy = vi.spyOn(pending, 'then')

  for (let i = 0; i < 1000; i += 1) {
    view.rerender(renderActivity(PendingLazy, 'hidden', 'first'))
    view.rerender(renderActivity(PendingLazy, 'visible', 'first'))
    if (i === 99 || i === 999) {
      expect(thenSpy).toHaveBeenCalledTimes(0)
    }
  }

  view.rerender(renderActivity(PendingLazy, 'hidden', 'first'))
  await act(async () => {
    resolvePending({ default: LoadedView })
  })
  view.rerender(renderActivity(PendingLazy, 'visible', 'revealed'))
  expect(view.container.textContent).toBe('revealed')
  expect(pendingFactory).toHaveBeenCalledTimes(1)
  view.unmount()

  let attempts = 0
  let rejectHidden!: (error: Error) => void
  const RetryLazy = lazyWithPreload(
    () => {
      attempts += 1
      if (attempts === 1) {
        return new Promise<{ default: typeof LoadedView }>((_, reject) => {
          rejectHidden = reject
        })
      }
      if (attempts === 2) {
        return Promise.reject(new Error('chunk failed'))
      }
      return Promise.resolve({ default: LoadedView })
    },
    { retries: 0, canRecover: () => false }
  )
  const renderRetry = (mode: 'visible' | 'hidden') =>
    createElement(RetryBoundary, null, renderActivity(RetryLazy, mode, 'retried'))

  const retryView = render(renderRetry('visible'))
  retryView.rerender(renderRetry('hidden'))
  await act(async () => {
    rejectHidden(new Error('hidden chunk failed'))
  })
  retryView.rerender(renderRetry('visible'))
  await vi.waitFor(() =>
    expect(retryView.container.querySelector('button')?.textContent).toBe('Retry')
  )
  await act(async () => {
    retryView.container.querySelector('button')?.click()
  })
  expect(retryView.container.textContent).toBe('retried')
  expect(attempts).toBe(3)
})
