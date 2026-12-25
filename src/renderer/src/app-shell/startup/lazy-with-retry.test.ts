// @vitest-environment happy-dom
import { Activity, Component, createElement, type ReactNode } from 'react'
import { jsx } from 'react/jsx-runtime'
import { act, cleanup, render } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { ORCA_RENDERER_UNLOAD_PREVENTED_EVENT } from '../../../../shared/app-lifecycle/shutdown/renderer-shutdown-events'
import { ORCA_APP_RESTART_ABORTED_EVENT } from '../../../../shared/updater/updater-renderer-events'
import { lazyWithPreload, type LazyChunkLoadError, type loadLazyWithRetry } from './lazy-with-retry'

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
  recoveryWindow.storage.set('orca:lazy-chunk-reload-attempted', 'prior-document')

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

it('surfaces a rejected WithFallback load to the error boundary and loads again on Retry', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => undefined)
  let attempts = 0
  const Lazy = lazyWithPreload(
    async () => {
      attempts += 1
      if (attempts === 1) {
        throw new Error('chunk failed')
      }
      return { default: LoadedView }
    },
    { retries: 0, canRecover: () => false }
  )

  const { container } = render(
    createElement(
      RetryBoundary,
      null,
      createElement(Lazy.WithFallback, {
        fallback: createElement('span', null, 'loading'),
        label: 'ready'
      })
    )
  )

  await vi.waitFor(() => expect(container.querySelector('button')?.textContent).toBe('Retry'))
  await act(async () => {
    container.querySelector('button')?.click()
  })
  expect(container.textContent).toBe('ready')
  expect(attempts).toBe(2)
})

it('shows the view with one import after hide/reveal or unmount while pending', async () => {
  let resolveHidden!: (mod: { default: typeof LoadedView }) => void
  const hiddenFactory = vi.fn(
    () =>
      new Promise<{ default: typeof LoadedView }>((resolve) => {
        resolveHidden = resolve
      })
  )
  const HiddenLazy = lazyWithPreload(hiddenFactory, { retries: 0, canRecover: () => false })
  const fallback = createElement('span', null, 'loading')

  const renderActivity = (mode: 'visible' | 'hidden', label: string) =>
    jsx(Activity, {
      mode,
      children: createElement(HiddenLazy.WithFallback, { fallback, label })
    })

  const view = render(renderActivity('visible', 'first'))
  expect(HiddenLazy.WithFallback.getPending()).not.toBeNull()
  expect(view.container.textContent).toBe('loading')

  view.rerender(renderActivity('hidden', 'first'))
  await act(async () => {
    resolveHidden({ default: LoadedView })
  })
  view.rerender(renderActivity('visible', 'revealed'))
  expect(view.container.textContent).toBe('revealed')
  expect(hiddenFactory).toHaveBeenCalledTimes(1)

  let resolveUnmounted!: (mod: { default: typeof LoadedView }) => void
  const unmountFactory = vi.fn(
    () =>
      new Promise<{ default: typeof LoadedView }>((resolve) => {
        resolveUnmounted = resolve
      })
  )
  const UnmountLazy = lazyWithPreload(unmountFactory, { retries: 0, canRecover: () => false })
  const firstMount = render(
    createElement(UnmountLazy.WithFallback, { fallback, label: 'unmounted' })
  )
  firstMount.unmount()
  await act(async () => {
    resolveUnmounted({ default: LoadedView })
  })
  const remount = render(createElement(UnmountLazy.WithFallback, { fallback, label: 'remounted' }))
  expect(remount.container.textContent).toBe('remounted')
  expect(unmountFactory).toHaveBeenCalledTimes(1)
})
