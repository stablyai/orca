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
  const observers: MainWindowLoadObserver[] = []
  const prompts: { retry: () => void; releasePrompt?: () => void }[] = []
  const outcomes: { status: string; afterPrompt?: boolean }[] = []
  let resolveCheck: (allowed: boolean) => void = () => undefined
  const canRecoverRenderer = vi.fn(() => new Promise<boolean>((r) => (resolveCheck = r)))
  const watchdog = createRendererRecoveryReloadWatchdog({
    isRecoveryPending,
    isWindowClosing: () => false,
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: watchdog reads only webContents and isDestroyed.
    mainWindow: {
      webContents: Object.assign(new EventEmitter(), { id: 1 }),
      isDestroyed: () => false
    } as unknown as BrowserWindow,
    opts: {
      canRecoverRenderer,
      onRecoveryReloadOutcome: (o) => outcomes.push(o),
      onRendererRecoveryExhausted: (i) => prompts.push(i)
    },
    reloadMainWindow: (o) => observers.push(o),
    rendererWebContentsId: 1
  })
  const resolve = (ok: boolean) => (resolveCheck(ok), Promise.resolve())
  return { watchdog, observers, prompts, outcomes, canRecoverRenderer, resolve }
}

it('watchdog fail() and retryFrom() probe canRecoverRenderer, hold prompt across awaits, and recheck state', async () => {
  vi.useFakeTimers()
  const err = Object.assign(new Error('ERR_FAILED'), { code: 'ERR_FAILED' })
  const f = setupWatchdog()
  f.watchdog.issue({ reason: 'crashed', exitCode: 1 }, 1)
  await vi.advanceTimersByTimeAsync(RENDERER_RECOVERY_LOAD_TIMEOUT_MS)
  await f.resolve(false)
  expect([f.canRecoverRenderer.mock.calls.length, f.observers.length, f.prompts.length]).toEqual([
    1, 1, 0
  ])
  // Clear during a pending fail check suppresses retry after resolve.
  f.watchdog.issue({ reason: 'crashed', exitCode: 1 }, 2)
  f.observers[1]?.onError?.(err)
  f.watchdog.clear()
  await f.resolve(true)
  expect(f.observers).toHaveLength(2)
  // retryFrom holds prompt across await and rechecks pending death recovery and permission denial.
  let recoveryPending = false
  const r = setupWatchdog(() => recoveryPending)
  const details = { reason: 'crashed' as const, exitCode: 0x80000003 }
  r.watchdog.escalate({ details, recentRecoveryCount: 3 }, 'crash-loop')
  r.prompts[0]?.retry()
  r.watchdog.escalate({ details, recentRecoveryCount: 4 }, 'crash-loop')
  recoveryPending = true
  await r.resolve(true)
  expect([r.prompts.length, r.observers.length]).toEqual([1, 0])
  // Manual Reload after stalled attempt 2 resets attempt to 1; late load clears prompt with afterPrompt.
  const stallTwo = async (c: ReturnType<typeof setupWatchdog>, timeoutSecond = false) => {
    c.watchdog.issue(details, 1)
    for (const i of [0, 1]) {
      await (i && timeoutSecond
        ? vi.advanceTimersByTimeAsync(RENDERER_RECOVERY_LOAD_TIMEOUT_MS)
        : c.observers[i]?.onError?.(err))
      await c.resolve(true)
    }
  }
  const b = setupWatchdog()
  await stallTwo(b)
  b.prompts[0]?.retry()
  await b.resolve(true)
  b.observers[2]?.onError?.(err)
  await b.resolve(true)
  expect([b.observers.length, b.prompts.length]).toEqual([4, 1])
  const l = setupWatchdog()
  await stallTwo(l, true)
  l.observers[1]?.onLoaded?.()
  expect(l.outcomes.at(-1)).toMatchObject({ status: 'loaded', afterPrompt: true })
  l.watchdog.escalate({ details, recentRecoveryCount: 2 }, 'crash-loop')
  const afterLate = l.prompts.length
  l.prompts[1]?.releasePrompt?.()
  l.watchdog.escalate({ details, recentRecoveryCount: 3 }, 'crash-loop')
  const afterRelease = l.prompts.length
  l.prompts[2]?.retry()
  l.prompts[2]?.releasePrompt?.()
  l.watchdog.escalate({ details, recentRecoveryCount: 4 }, 'crash-loop')
  expect([afterLate, afterRelease, l.prompts.length]).toEqual([2, 3, 3])
})

it('waits for ACL verdict, preserves ACL actions, and skips fallback when state clears during wait', async () => {
  let [suspect, sigActive, stale] = [true, true, false]
  let diagnosis: { detail: string; commands: string[] } | null = null
  let resolveAcl: () => void = () => undefined
  const shown: MessageBoxOptions[] = []
  const [copy, reload, quit] = [vi.fn(), vi.fn(), vi.fn()]
  const runPrompt = (overrides?: Partial<RendererRecoveryPromptDeps>) =>
    presentRendererRecoveryPrompt({
      recentRecoveryCount: 3,
      failure: 'crash-loop',
      windowsPreDocumentCrashSignature: () => sigActive,
      isQuitting: () => stale,
      diagnose: () => diagnosis,
      isInstallDirAclSuspect: () => suspect,
      waitForInstallDirAclVerdict: () => new Promise((r) => (resolveAcl = r)),
      showMessageBox: async (o) => (
        shown.push(o),
        { response: o.buttons!.length - 1, checkboxChecked: false }
      ),
      copyToClipboard: copy,
      reload,
      quit,
      ...overrides
    })
  const poisonedRun = runPrompt()
  expect(shown).toHaveLength(0)
  suspect = false
  diagnosis = { detail: 'ACL poisoned', commands: ['icacls ...'] }
  resolveAcl()
  await poisonedRun
  expect(shown[0]?.buttons).toEqual(['Reload', 'Copy Commands', 'Quit'])
  // Clean ACL verdict falls back to Quit-only; stale/recovered window during ACL wait skips dialog.
  shown.length = 0
  diagnosis = null
  await runPrompt({ waitForInstallDirAclVerdict: () => Promise.resolve() })
  expect(shown[0]).toMatchObject({ buttons: ['Quit'], defaultId: 0, cancelId: 0 })
  shown.length = 0
  suspect = true
  const staleRun = runPrompt()
  stale = true
  sigActive = suspect = false
  resolveAcl()
  await staleRun
  expect([shown.length, quit.mock.calls.length]).toEqual([0, 2])
  // Stale generation while dialog is open blocks Copy Commands, Reload, and Quit responses.
  diagnosis = { detail: 'ACL poisoned', commands: ['icacls ...'] }
  for (const response of [0, 1, 2]) {
    stale = sigActive = false
    await runPrompt({
      showMessageBox: async () => ((stale = true), { response, checkboxChecked: false })
    })
  }
  expect([copy, reload, quit].map((fn) => fn.mock.calls.length)).toEqual([0, 0, 2])
})

it('matches packaged Windows pre-document 0x80000003 + ERR_FAILED in both orders and resets cleanly', () => {
  const preDoc = { rendererDocumentLoaded: false }
  const bp = (exitCode: number) => ({ reason: 'crashed' as const, exitCode })
  const [e, d, m] = (['win32', 'win32', 'darwin'] as const).map((platform) =>
    createWindowsPreDocumentCrashSignatureTracker({ isPackaged: true, platform })
  )
  e.recordLoadError('ERR_FAILED')
  e.recordRendererDeath(bp(-2147483645), preDoc)
  expect(e.matchesExhaustedSignature('crash-loop')).toBe(false)
  e.recordRendererDeath(bp(0x80000003), preDoc)
  expect(
    (['crash-loop', 'reload-stalled', 'low-commit', 'launch-failed'] as const).map((c) =>
      e.matchesExhaustedSignature(c)
    )
  ).toEqual([true, true, false, false])
  e.recordLoadSucceeded()
  d.recordRendererDeath(bp(0x80000003), preDoc)
  d.recordRendererDeath(bp(-2147483645), preDoc)
  const beforeErr = d.matchesExhaustedSignature('crash-loop')
  d.recordLoadError('ERR_FAILED')
  const afterErr = d.matchesExhaustedSignature('crash-loop')
  d.recordRendererDeath({ reason: 'oom', exitCode: 0 }, preDoc)
  m.recordLoadError('ERR_FAILED')
  m.recordRendererDeath(bp(0x80000003), preDoc)
  m.recordRendererDeath(bp(0x80000003), preDoc)
  expect([
    beforeErr,
    afterErr,
    ...[e, d, m].map((t) => t.matchesExhaustedSignature('crash-loop'))
  ]).toEqual([false, true, false, false, false])
})
