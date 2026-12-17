// @vitest-environment happy-dom
import { ipcRenderer } from 'electron'
import { expect, it, vi } from 'vitest'
import { updaterApi } from '../../../../preload/api/updater/updater-bridge'
import {
  createShutdownCheckpointBeforeUnloadHandler,
  createShutdownCheckpointGuard
} from '../shutdown/shutdown-checkpoint-guard'
import { appApi } from '../../../../preload/api/app-bridge'
import { registerAppRestartRequestIpcBridge } from '@/hooks/ipc-events/native-app/app-restart-request-ipc-bridge'
import {
  isIntentionalAppRestartInProgress,
  registerUpdaterBeforeUnloadBypass
} from '../updates/updater-beforeunload'
import { holdAutomaticChunkRecovery } from './lazy-chunk-recovery-guards'
import { requestInstalledBundleRestart } from './lazy-chunk-recovery-reload'

vi.mock('electron', async () => {
  const { EventEmitter } = await import('node:events')
  return { ipcRenderer: Object.assign(new EventEmitter(), { invoke: vi.fn(), send: vi.fn() }) }
})

it('preserves edits removed during the restart checkpoint and held across a forwarded recovery', async () => {
  const unsubs = [registerUpdaterBeforeUnloadBypass()]
  vi.stubGlobal('api', { app: appApi })
  registerAppRestartRequestIpcBridge(unsubs)
  let release: (() => void) | undefined
  let edits: string | undefined = 'only copy'
  vi.mocked(ipcRenderer.invoke).mockImplementation(async (channel) => {
    if (channel === 'app:await-before-unload-checkpoint') {
      release ??= holdAutomaticChunkRecovery()
      return { ok: true }
    }
    if (channel === 'app:restart') {
      edits = undefined
    }
    throw new Error('Window closed')
  })
  try {
    await expect(requestInstalledBundleRestart(window)).resolves.toBe('checkpoint-refused')
    expect(release).toBeDefined()
    expect(isIntentionalAppRestartInProgress()).toBe(false)
    ipcRenderer.emit('app:restartRequested', {}, true)
    expect(isIntentionalAppRestartInProgress()).toBe(false)
    expect(edits).toBe('only copy')
  } finally {
    release?.()
    unsubs.forEach((unsubscribe) => unsubscribe())
    vi.unstubAllGlobals()
  }
})

it('restores dirty-close protection as soon as another window owns the restart', async () => {
  const unsubscribe = registerUpdaterBeforeUnloadBypass()
  vi.mocked(ipcRenderer.invoke).mockImplementation(async (channel) =>
    channel === 'app:restart' ? 'handed-to-main-window' : { ok: true }
  )
  try {
    await appApi.restart(() => true)
    expect(isIntentionalAppRestartInProgress()).toBe(false)
  } finally {
    unsubscribe()
  }
})

it('retains the install checkpoint when an automatic restart loses the race', async () => {
  const started = Promise.withResolvers<void>()
  const restart = Promise.withResolvers<void>()
  vi.mocked(ipcRenderer.invoke).mockImplementation(async (channel) => {
    if (channel === 'app:restart') {
      started.resolve()
      return restart.promise
    }
    return channel === 'updater:quitAndInstall' ? { accepted: true } : { ok: true }
  })
  let captures = 0
  const checkpoint = createShutdownCheckpointGuard(() => {
    captures++
  })
  const unsubscribe = registerUpdaterBeforeUnloadBypass(checkpoint)
  const persist = createShutdownCheckpointBeforeUnloadHandler(checkpoint)
  window.addEventListener('beforeunload', persist)
  try {
    const automatic = appApi.restart(() => true)
    await started.promise
    await updaterApi.quitAndInstall()
    restart.reject(new Error('Automatic restart superseded'))
    await expect(automatic).rejects.toThrow('superseded')
    expect(isIntentionalAppRestartInProgress()).toBe(true)
    window.dispatchEvent(new Event('beforeunload'))
    expect(captures).toBe(1)
    ipcRenderer.emit('updater:quitAndInstallAborted', {})
    expect(isIntentionalAppRestartInProgress()).toBe(false)
    window.dispatchEvent(new Event('beforeunload'))
    expect(captures).toBe(2)
  } finally {
    window.removeEventListener('beforeunload', persist)
    unsubscribe()
  }
})
