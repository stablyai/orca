import { BrowserWindow } from 'electron'
import { expect, it, onTestFinished, vi } from 'vitest'
import type { MainWindowLoadObserver } from '../main-window/main-window-contracts'
import { installMainWindowFocusLifecycle } from '../main-window/main-window-focus-lifecycle'
import { quitAttemptCoordinator } from '../quit-attempt-coordinator'

vi.mock('electron', async () => {
  const { EventEmitter } = await import('node:events')
  return {
    app: { isPackaged: true },
    ipcMain: new EventEmitter(),
    BrowserWindow: class extends EventEmitter {
      webContents = Object.assign(new EventEmitter(), {
        id: 1,
        isLoadingMainFrame: () => false,
        getURL: () => 'file:///index.html'
      })
      isDestroyed() {
        return false
      }
    }
  }
})
vi.mock('../../dock/unread-dock-badge-coordinator', () => ({ dropUnreadDockBadgeWindow() {} }))

function navigate(webContents: Electron.WebContents) {
  const navigation = { isMainFrame: true, isSameDocument: false }
  webContents.emit('did-start-navigation', navigation, 'file:///index.html', false, true)
}

async function recover(reason: 'launch-failed' | 'crashed') {
  vi.useFakeTimers()
  const window = new BrowserWindow({ show: false })
  const { webContents } = window
  const state = { closed: false, quitting: false }
  vi.spyOn(window, 'isDestroyed').mockImplementation(() => state.closed)
  const loads: MainWindowLoadObserver[] = []
  const outcomes: string[] = []
  const prompts: string[] = []
  const lifecycle = installMainWindowFocusLifecycle({
    mainWindow: window,
    rendererWebContentsId: 1,
    isWindowClosing: () => false,
    reloadMainWindow: (observer) => loads.push(observer),
    opts: {
      getIsQuitting: () => state.quitting,
      onRecoveryReloadOutcome: ({ status }) => outcomes.push(status),
      onRendererRecoveryExhausted: ({ cause }) => prompts.push(cause ?? '')
    }
  })
  onTestFinished(() => {
    lifecycle.dispose()
    quitAttemptCoordinator.resetForTests()
    vi.useRealTimers()
  })
  const details = { reason, exitCode: reason === 'launch-failed' ? 18 : 5 }
  const gone = () => webContents.emit('render-process-gone', {}, details)
  gone()
  await vi.dynamicImportSettled()
  await vi.advanceTimersByTimeAsync(250)
  return { loads, outcomes, prompts, gone, lifecycle, state, webContents }
}

it.each(['launch-failed', 'crashed'] as const)(
  'lets a posted %s own recovery after ERR_FAILED',
  async (reason) => {
    const { loads, outcomes, prompts, gone } = await recover(reason)
    loads[0]!.onError!(new Error('ERR_FAILED'))
    setImmediate(gone)
    await vi.advanceTimersByTimeAsync(0)
    expect(outcomes).toEqual(['failed'])
    expect(loads).toHaveLength(1)
    await vi.advanceTimersByTimeAsync(reason === 'launch-failed' ? 1000 : 250)
    expect(loads).toHaveLength(2)
    expect(prompts).toEqual([])
  }
)

it('retains the bounded fallback across resume when no death follows', async () => {
  const { loads, outcomes, prompts, lifecycle } = await recover('launch-failed')
  loads[0]!.onError!(new Error('ERR_FAILED'))
  lifecycle.notifySystemResume()
  await vi.advanceTimersByTimeAsync(250)
  loads[1]!.onError!(new Error('ERR_FAILED'))
  expect(prompts).toEqual([])
  await vi.advanceTimersByTimeAsync(250)
  expect(outcomes).toEqual(['failed', 'failed'])
  expect(prompts).toEqual(['reload-stalled'])
  expect(vi.getTimerCount()).toBe(0)
})

it.each(['closed', 'dispose'] as const)('cancels deferred recovery on %s', async (stop) => {
  const { loads, prompts, state, lifecycle } = await recover('launch-failed')
  loads[0]!.onError!(new Error('ERR_FAILED'))
  if (stop === 'dispose') {
    lifecycle.dispose()
  } else {
    state[stop] = true
  }
  await vi.advanceTimersByTimeAsync(1000)
  expect(loads).toHaveLength(1)
  expect(prompts).toEqual([])
  expect(vi.getTimerCount()).toBe(0)
})

it('allows only the launch prompt when the last backoff fails', async () => {
  const { loads, prompts, gone } = await recover('launch-failed')
  for (const delay of [1000, 2000, 4000, 8000, 15000, 30000, 60000, 250]) {
    loads.at(-1)!.onError!(new Error('ERR_FAILED'))
    setImmediate(gone)
    await vi.advanceTimersByTimeAsync(delay)
  }
  expect(loads).toHaveLength(8)
  expect(prompts).toEqual(['launch-failed'])
  expect(vi.getTimerCount()).toBe(0)
})

it('leaves an open crash prompt in charge when the outstanding load rejects', async () => {
  const { loads, prompts, gone } = await recover('crashed')
  for (let i = 0; i < 3; i++) {
    gone()
    await vi.advanceTimersByTimeAsync(250)
  }
  loads[2]!.onError!(new Error('ERR_FAILED'))
  await vi.advanceTimersByTimeAsync(250)
  expect(prompts).toEqual(['crash-loop'])
  expect(loads).toHaveLength(3)
  expect(vi.getTimerCount()).toBe(0)
})

it.each([false, true])(
  'resumes one failed load after quit is canceled (death during quit: %s)',
  async (death) => {
    const { loads, outcomes, prompts, state, gone } = await recover('launch-failed')
    loads[0]!.onError!(new Error('ERR_FAILED'))
    quitAttemptCoordinator.beginAttempt()
    state.quitting = true
    if (death) {
      gone()
    }
    await vi.advanceTimersByTimeAsync(1000)
    expect(loads).toHaveLength(1)
    state.quitting = false
    quitAttemptCoordinator.abortAttempt()
    await vi.advanceTimersByTimeAsync(1000)
    expect(loads).toHaveLength(2)
    expect(outcomes).toEqual(['failed'])
    expect(prompts).toEqual([])
  }
)

it('drops deferred recovery when quit completes', async () => {
  const { loads, outcomes, prompts, state, lifecycle } = await recover('crashed')
  loads[0]!.onError!(new Error('ERR_FAILED'))
  quitAttemptCoordinator.beginAttempt()
  state.quitting = true
  await vi.advanceTimersByTimeAsync(1000)
  state.closed = true
  lifecycle.dispose()
  quitAttemptCoordinator.clearActiveAttempt()
  expect(vi.getTimerCount()).toBe(0)
  expect(loads).toHaveLength(1)
  expect(outcomes).toEqual(['failed'])
  expect(prompts).toEqual([])
})

it('retains recovery when a quit veto follows the scheduled launch retry', async () => {
  const { loads, outcomes, prompts, state, gone } = await recover('launch-failed')
  loads[0]!.onError!(new Error('ERR_FAILED'))
  await vi.advanceTimersByTimeAsync(20)
  gone()
  await vi.advanceTimersByTimeAsync(300)
  quitAttemptCoordinator.beginAttempt()
  state.quitting = true
  await vi.advanceTimersByTimeAsync(1000)
  state.quitting = false
  quitAttemptCoordinator.abortAttempt()
  await vi.advanceTimersByTimeAsync(45000 - 1320 - 1)
  expect(prompts).toEqual([])
  await vi.advanceTimersByTimeAsync(1)
  expect(prompts).toEqual(['reload-stalled'])
  expect(loads).toHaveLength(2)
  expect(outcomes).toEqual(['failed', 'timeout'])
})

it.each([60, 600, 1500])(
  'does not interrupt an independent navigation finishing at %i ms',
  async (finish) => {
    const { loads, prompts, webContents } = await recover('launch-failed')
    loads[0]!.onError!(new Error('ERR_FAILED'))
    await vi.advanceTimersByTimeAsync(30)
    navigate(webContents)
    await vi.advanceTimersByTimeAsync(finish - 30)
    webContents.emit('did-navigate')
    webContents.emit('dom-ready')
    webContents.emit('did-finish-load')
    await vi.advanceTimersByTimeAsync(180000)
    expect(loads).toHaveLength(1)
    expect(prompts).toEqual([])
    expect(vi.getTimerCount()).toBe(0)
  }
)

it.each([false, true])(
  'keeps the stale finish deadline and retries explicit failures (failed: %s)',
  async (failed) => {
    const { loads, gone, webContents, prompts } = await recover('launch-failed')
    loads[0]!.onError!(new Error('ERR_FAILED'))
    await vi.advanceTimersByTimeAsync(20)
    gone()
    await vi.advanceTimersByTimeAsync(300)
    webContents.emit('did-finish-load')
    await vi.advanceTimersByTimeAsync(700)
    expect(loads).toHaveLength(2)
    if (failed) {
      loads[1]!.onError!(new Error('ERR_FAILED'))
      await vi.advanceTimersByTimeAsync(250)
      expect(loads).toHaveLength(3)
      loads[2]!.onLoaded!()
      expect(prompts).toEqual([])
      return
    }
    await vi.advanceTimersByTimeAsync(45000 - 1020 - 1)
    expect(prompts).toEqual([])
    await vi.advanceTimersByTimeAsync(1)
    expect(prompts).toEqual(['reload-stalled'])
  }
)

it.each([null, -3, -2, -6])(
  'keeps the scheduled retry when a replacement stalls or fails (%s)',
  async (code) => {
    const { loads, prompts, webContents, gone } = await recover('launch-failed')
    loads[0]!.onError!(new Error('ERR_FAILED'))
    await vi.advanceTimersByTimeAsync(20)
    gone()
    await vi.advanceTimersByTimeAsync(10)
    navigate(webContents)
    if (code !== null) {
      await vi.advanceTimersByTimeAsync(30)
      const name = code === -3 ? 'ERR_ABORTED' : code === -2 ? 'ERR_FAILED' : 'ERR_FILE_NOT_FOUND'
      webContents.emit('did-fail-provisional-load', {}, code, name, 'file:///index.html', true)
      webContents.emit('did-fail-load', {}, code, name, 'file:///index.html', true)
    }
    await vi.advanceTimersByTimeAsync(code === null ? 989 : 959)
    expect(loads).toHaveLength(1)
    await vi.advanceTimersByTimeAsync(1)
    expect(loads).toHaveLength(2)
    loads[1]!.onLoaded!()
    expect(prompts).toEqual([])
    expect(vi.getTimerCount()).toBe(0)
  }
)

it('keeps one grace deadline across repeated failed replacements', async () => {
  const { loads, prompts, outcomes, webContents } = await recover('launch-failed')
  loads[0]!.onError!(new Error('ERR_FAILED'))
  for (const elapsed of [200, 49]) {
    navigate(webContents)
    webContents.emit('did-fail-load', {}, -2, 'ERR_FAILED', 'file:///index.html', true)
    await vi.advanceTimersByTimeAsync(elapsed)
  }
  expect(prompts).toEqual([])
  await vi.advanceTimersByTimeAsync(1)
  expect(prompts).toEqual(['reload-stalled'])
  expect(outcomes).toEqual(['failed'])
})
