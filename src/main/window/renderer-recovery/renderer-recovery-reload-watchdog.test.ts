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
vi.mock('../../i18n/main-i18n', () => ({ translateMain: (_k: string, f: string) => f }))

afterEach(() => vi.useRealTimers())

function setupWatchdog(isRecoveryPending = () => false) {
  const [observers, retries, releases]: [MainWindowLoadObserver[], (() => void)[], (() => void)[]] =
    [[], [], []]
  const outcomes: { status: string; afterPrompt?: boolean }[] = []
  let resolveCheck: (allowed: boolean) => void = () => undefined
  const canRecoverRenderer = vi.fn(() => new Promise<boolean>((r) => (resolveCheck = r)))
  const webContents = Object.assign(new EventEmitter(), { id: 1 })
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: watchdog reads only webContents and isDestroyed.
  const mainWindow = { webContents, isDestroyed: () => false } as unknown as BrowserWindow
  const watchdog = createRendererRecoveryReloadWatchdog({
    isRecoveryPending,
    isWindowClosing: () => false,
    mainWindow,
    opts: {
      canRecoverRenderer,
      onRecoveryReloadOutcome: (outcome) => outcomes.push(outcome),
      onRendererRecoveryExhausted: ({ retry, releasePrompt }) => {
        retries.push(retry)
        if (releasePrompt) {
          releases.push(releasePrompt)
        }
      }
    },
    reloadMainWindow: (observer) => observers.push(observer),
    rendererWebContentsId: 1
  })
  const resolve = async (ok: boolean) => {
    resolveCheck(ok)
    await Promise.resolve()
  }
  return { watchdog, observers, retries, releases, outcomes, canRecoverRenderer, resolve }
}

it('watchdog fail() and retryFrom() probe canRecoverRenderer, hold prompt across awaits, and recheck state', async () => {
  vi.useFakeTimers()
  const err = Object.assign(new Error('ERR_FAILED'), { code: 'ERR_FAILED' })
  const failCase = setupWatchdog()
  failCase.watchdog.issue({ reason: 'crashed', exitCode: 1 }, 1)
  await vi.advanceTimersByTimeAsync(RENDERER_RECOVERY_LOAD_TIMEOUT_MS)
  expect(failCase.canRecoverRenderer).toHaveBeenCalledTimes(1)
  await failCase.resolve(false)
  expect(failCase.observers).toHaveLength(1)
  expect(failCase.retries).toHaveLength(0)
  // Clear during a pending fail check suppresses retry after resolve.
  failCase.watchdog.issue({ reason: 'crashed', exitCode: 1 }, 2)
  failCase.observers[1]?.onError?.(err)
  failCase.watchdog.clear()
  await failCase.resolve(true)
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
  await retryCase.resolve(true)
  expect(retryCase.observers).toHaveLength(0)
  // Manual Reload after stalled attempt 2 resets attempt to 1; late load clears prompt with afterPrompt.
  const stallTwo = async (c: ReturnType<typeof setupWatchdog>, timeoutSecond = false) => {
    c.watchdog.issue(details, 1)
    for (const i of [0, 1]) {
      if (i === 1 && timeoutSecond) {
        await vi.advanceTimersByTimeAsync(RENDERER_RECOVERY_LOAD_TIMEOUT_MS)
      } else {
        c.observers[i]?.onError?.(err)
      }
      await c.resolve(true)
    }
  }
  const retryBudget = setupWatchdog()
  await stallTwo(retryBudget)
  expect(retryBudget.retries).toHaveLength(1)
  retryBudget.retries[0]?.()
  await retryBudget.resolve(true)
  expect(retryBudget.observers).toHaveLength(3)
  retryBudget.observers[2]?.onError?.(err)
  await retryBudget.resolve(true)
  expect([retryBudget.observers.length, retryBudget.retries.length]).toEqual([4, 1])
  const late = setupWatchdog()
  await stallTwo(late, true)
  expect(late.retries).toHaveLength(1)
  late.observers[1]?.onLoaded?.()
  expect(late.outcomes.at(-1)).toMatchObject({ status: 'loaded', afterPrompt: true })
  late.watchdog.escalate({ details, recentRecoveryCount: 2 }, 'crash-loop')
  expect(late.retries).toHaveLength(2)
  late.releases[1]?.()
  late.watchdog.escalate({ details, recentRecoveryCount: 3 }, 'crash-loop')
  expect(late.retries).toHaveLength(3)
  late.retries[2]?.()
  late.releases[2]?.()
  late.watchdog.escalate({ details, recentRecoveryCount: 4 }, 'crash-loop')
  expect(late.retries).toHaveLength(3)
})

it('waits for ACL verdict, preserves ACL actions, and skips fallback when state clears during wait', async () => {
  let [suspect, sigActive, stale] = [true, true, false]
  let diagnosis: { detail: string; commands: string[] } | null = null
  let resolveAclVerdict: () => void = () => undefined
  const shown: MessageBoxOptions[] = []
  const [copyToClipboard, reload, quit] = [vi.fn(), vi.fn(), vi.fn()]
  const baseDeps = (): RendererRecoveryPromptDeps => ({
    recentRecoveryCount: 3,
    failure: 'crash-loop',
    windowsPreDocumentCrashSignature: () => sigActive,
    isQuitting: () => stale,
    diagnose: () => diagnosis,
    isInstallDirAclSuspect: () => suspect,
    waitForInstallDirAclVerdict: () => new Promise((r) => (resolveAclVerdict = r)),
    showMessageBox: (options) => {
      shown.push(options)
      return Promise.resolve({ response: options.buttons!.length - 1, checkboxChecked: false })
    },
    copyToClipboard,
    reload,
    quit
  })
  const poisonedRun = presentRendererRecoveryPrompt(baseDeps())
  expect(shown).toHaveLength(0)
  suspect = false
  diagnosis = { detail: 'ACL poisoned', commands: ['icacls ...'] }
  resolveAclVerdict()
  await poisonedRun
  expect(shown[0]?.buttons).toEqual(['Reload', 'Copy Commands', 'Quit'])
  // Clean ACL verdict falls back to Quit-only; stale/recovered window during ACL wait skips dialog.
  shown.length = 0
  diagnosis = null
  await presentRendererRecoveryPrompt({
    ...baseDeps(),
    waitForInstallDirAclVerdict: () => Promise.resolve()
  })
  expect(shown[0]).toMatchObject({ buttons: ['Quit'], defaultId: 0, cancelId: 0 })
  shown.length = 0
  suspect = true
  const staleRun = presentRendererRecoveryPrompt(baseDeps())
  stale = true
  sigActive = suspect = false
  resolveAclVerdict()
  await staleRun
  expect([shown.length, quit.mock.calls.length]).toEqual([0, 2])
  // Stale generation while dialog is open blocks Copy Commands, Reload, and Quit responses.
  diagnosis = { detail: 'ACL poisoned', commands: ['icacls ...'] }
  for (const response of [0, 1, 2]) {
    stale = sigActive = false
    await presentRendererRecoveryPrompt({
      ...baseDeps(),
      showMessageBox: async () => {
        stale = true
        return { response, checkboxChecked: false }
      }
    })
  }
  expect([
    copyToClipboard.mock.calls.length,
    reload.mock.calls.length,
    quit.mock.calls.length
  ]).toEqual([0, 0, 2])
})

it('matches packaged Windows pre-document 0x80000003 + ERR_FAILED in both orders and resets cleanly', () => {
  const preDoc = { rendererDocumentLoaded: false }
  const bp = (exitCode: number) => ({ reason: 'crashed' as const, exitCode })
  const make = (platform: NodeJS.Platform = 'win32') =>
    createWindowsPreDocumentCrashSignatureTracker({ isPackaged: true, platform })
  const errFirst = make()
  errFirst.recordLoadError('ERR_FAILED')
  errFirst.recordRendererDeath(bp(-2147483645), preDoc)
  expect(errFirst.matchesExhaustedSignature('crash-loop')).toBe(false)
  errFirst.recordRendererDeath(bp(0x80000003), preDoc)
  expect(
    (['crash-loop', 'reload-stalled', 'low-commit', 'launch-failed'] as const).map((c) =>
      errFirst.matchesExhaustedSignature(c)
    )
  ).toEqual([true, true, false, false])
  errFirst.recordLoadSucceeded()
  expect(errFirst.matchesExhaustedSignature('crash-loop')).toBe(false)
  const deathFirst = make()
  deathFirst.recordRendererDeath(bp(0x80000003), preDoc)
  deathFirst.recordRendererDeath(bp(-2147483645), preDoc)
  expect(deathFirst.matchesExhaustedSignature('crash-loop')).toBe(false)
  deathFirst.recordLoadError('ERR_FAILED')
  expect(deathFirst.matchesExhaustedSignature('crash-loop')).toBe(true)
  deathFirst.recordRendererDeath({ reason: 'oom', exitCode: 0 }, preDoc)
  expect(deathFirst.matchesExhaustedSignature('crash-loop')).toBe(false)
  const mac = make('darwin')
  mac.recordLoadError('ERR_FAILED')
  mac.recordRendererDeath(bp(0x80000003), preDoc)
  mac.recordRendererDeath(bp(0x80000003), preDoc)
  expect(mac.matchesExhaustedSignature('crash-loop')).toBe(false)
})
