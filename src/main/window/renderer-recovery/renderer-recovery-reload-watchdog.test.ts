import { EventEmitter } from 'node:events'
import type { BrowserWindow, MessageBoxOptions } from 'electron'
import { afterEach, expect, it, vi } from 'vitest'
import type { MainWindowLoadObserver } from '../main-window/main-window-contracts'
import {
  createWindowsPreDocumentCrashSignatureTracker,
  presentRendererRecoveryPrompt,
  type RendererRecoveryPromptDeps
} from './renderer-recovery-prompt'
import {
  createRendererRecoveryReloadWatchdog,
  RENDERER_RECOVERY_LOAD_TIMEOUT_MS
} from './renderer-recovery-reload-watchdog'

vi.mock('electron', () => ({ app: { isPackaged: true } }))
vi.mock('../../i18n/main-i18n', () => ({
  translateMain: (_key: string, fallback: string) => fallback
}))

afterEach(() => vi.useRealTimers())

function setupWatchdog(isRecoveryPending = () => false) {
  const observers: MainWindowLoadObserver[] = []
  const retries: (() => void)[] = []
  let resolveCheck: (allowed: boolean) => void = () => undefined
  const canRecoverRenderer = vi.fn(
    () =>
      new Promise<boolean>((resolve) => {
        resolveCheck = resolve
      })
  )
  const webContents = Object.assign(new EventEmitter(), { id: 1 })
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: watchdog reads only webContents and isDestroyed.
  const mainWindow = { webContents, isDestroyed: () => false } as unknown as BrowserWindow
  const watchdog = createRendererRecoveryReloadWatchdog({
    isRecoveryPending,
    isWindowClosing: () => false,
    mainWindow,
    opts: { canRecoverRenderer, onRendererRecoveryExhausted: ({ retry }) => retries.push(retry) },
    reloadMainWindow: (observer) => observers.push(observer),
    rendererWebContentsId: 1
  })
  return {
    watchdog,
    observers,
    retries,
    canRecoverRenderer,
    resolve: (ok: boolean) => resolveCheck(ok)
  }
}

it('watchdog fail() and retryFrom() probe canRecoverRenderer, hold prompt across awaits, and recheck state', async () => {
  vi.useFakeTimers()
  const failCase = setupWatchdog()
  failCase.watchdog.issue({ reason: 'crashed', exitCode: 1 }, 1)
  await vi.advanceTimersByTimeAsync(RENDERER_RECOVERY_LOAD_TIMEOUT_MS)
  expect(failCase.canRecoverRenderer).toHaveBeenCalledTimes(1)
  failCase.resolve(false)
  await Promise.resolve()
  expect(failCase.observers).toHaveLength(1)
  expect(failCase.retries).toHaveLength(0)

  // Clear during a pending fail check suppresses retry after resolve.
  failCase.watchdog.issue({ reason: 'crashed', exitCode: 1 }, 2)
  failCase.observers[1]?.onError?.(Object.assign(new Error('ERR_FAILED'), { code: 'ERR_FAILED' }))
  failCase.watchdog.clear()
  failCase.resolve(true)
  await Promise.resolve()
  expect(failCase.observers).toHaveLength(2)

  // retryFrom holds prompt across await and rechecks pending death recovery and permission denial.
  let recoveryPending = false
  const retryCase = setupWatchdog(() => recoveryPending)
  const details = { reason: 'crashed' as const, exitCode: 0x80000003 }
  retryCase.watchdog.escalate({ details, recentRecoveryCount: 3 }, 'crash-loop')
  retryCase.retries[0]?.()
  retryCase.watchdog.escalate({ details, recentRecoveryCount: 4 }, 'crash-loop')
  expect(retryCase.retries).toHaveLength(1)
  recoveryPending = true
  retryCase.resolve(true)
  await Promise.resolve()
  expect(retryCase.observers).toHaveLength(0)

  recoveryPending = false
  retryCase.watchdog.escalate({ details, recentRecoveryCount: 4 }, 'crash-loop')
  retryCase.retries[1]?.()
  retryCase.resolve(false)
  await Promise.resolve()
  expect(retryCase.observers).toHaveLength(0)
})

it('waits for ACL verdict and preserves Copy Commands / Reload over neutral Windows Quit fallback', async () => {
  let suspect = true
  let diagnosis: { detail: string; commands: string[] } | null = null
  let resolveAclVerdict: () => void = () => undefined
  const shown: MessageBoxOptions[] = []
  const quit = vi.fn()
  const baseDeps = (): RendererRecoveryPromptDeps => ({
    recentRecoveryCount: 3,
    failure: 'crash-loop',
    windowsPreDocumentCrashSignature: true,
    isQuitting: () => false,
    diagnose: () => diagnosis,
    isInstallDirAclSuspect: () => suspect,
    waitForInstallDirAclVerdict: () =>
      new Promise((resolve) => {
        resolveAclVerdict = resolve
      }),
    showMessageBox: (options) => {
      shown.push(options)
      return Promise.resolve({ response: options.buttons!.length - 1, checkboxChecked: false })
    },
    copyToClipboard: () => undefined,
    reload: () => undefined,
    quit
  })

  const poisonedRun = presentRendererRecoveryPrompt(baseDeps())
  expect(shown).toHaveLength(0)
  suspect = false
  diagnosis = { detail: 'ACL poisoned', commands: ['icacls ...'] }
  resolveAclVerdict()
  await poisonedRun
  expect(shown[0]?.buttons).toEqual(['Reload', 'Copy Commands', 'Quit'])

  // Clean ACL verdict falls back to the neutral Quit-only dialog with approved copy.
  shown.length = 0
  diagnosis = null
  await presentRendererRecoveryPrompt({
    ...baseDeps(),
    waitForInstallDirAclVerdict: () => Promise.resolve()
  })
  expect(shown[0]).toMatchObject({
    buttons: ['Quit'],
    defaultId: 0,
    cancelId: 0,
    title: 'Orca keeps failing to load',
    message: 'Orca couldn’t open its window.',
    detail: 'Open Orca again. If it keeps failing, reinstall Orca.'
  })
  expect(quit).toHaveBeenCalledTimes(2)
})

it('matches packaged Windows pre-document 0x80000003 + ERR_FAILED in both orders and resets cleanly', () => {
  const preDoc = { rendererDocumentLoaded: false }
  const errFirst = createWindowsPreDocumentCrashSignatureTracker({
    isPackaged: true,
    platform: 'win32'
  })
  errFirst.recordLoadError('ERR_FAILED')
  errFirst.recordRendererDeath({ reason: 'crashed', exitCode: -2147483645 }, preDoc)
  expect(errFirst.matchesExhaustedSignature('crash-loop')).toBe(false)
  errFirst.recordRendererDeath({ reason: 'crashed', exitCode: 0x80000003 }, preDoc)
  expect(errFirst.matchesExhaustedSignature('crash-loop')).toBe(true)
  expect(errFirst.matchesExhaustedSignature('reload-stalled')).toBe(true)
  expect(errFirst.matchesExhaustedSignature('low-commit')).toBe(false)
  expect(errFirst.matchesExhaustedSignature('launch-failed')).toBe(false)
  errFirst.recordLoadSucceeded()
  expect(errFirst.matchesExhaustedSignature('crash-loop')).toBe(false)

  const deathFirst = createWindowsPreDocumentCrashSignatureTracker({
    isPackaged: true,
    platform: 'win32'
  })
  deathFirst.recordRendererDeath({ reason: 'crashed', exitCode: 0x80000003 }, preDoc)
  deathFirst.recordRendererDeath({ reason: 'crashed', exitCode: -2147483645 }, preDoc)
  expect(deathFirst.matchesExhaustedSignature('crash-loop')).toBe(false)
  deathFirst.recordLoadError('ERR_FAILED')
  expect(deathFirst.matchesExhaustedSignature('crash-loop')).toBe(true)
  deathFirst.recordRendererDeath({ reason: 'oom', exitCode: 0 }, preDoc)
  expect(deathFirst.matchesExhaustedSignature('crash-loop')).toBe(false)

  const mac = createWindowsPreDocumentCrashSignatureTracker({
    isPackaged: true,
    platform: 'darwin'
  })
  mac.recordLoadError('ERR_FAILED')
  mac.recordRendererDeath({ reason: 'crashed', exitCode: 0x80000003 }, preDoc)
  mac.recordRendererDeath({ reason: 'crashed', exitCode: 0x80000003 }, preDoc)
  expect(mac.matchesExhaustedSignature('crash-loop')).toBe(false)
})
