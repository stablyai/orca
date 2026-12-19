import { afterEach, expect, it, vi } from 'vitest'
import type { InstalledBundleRecoveryVerdict } from './installed-bundle-replacement'
import {
  createInstalledBundleRestartGate,
  type InstalledBundleTerminalKind
} from './installed-bundle-restart-gate'

const pm = vi.hoisted(() => ({
  box: vi.fn(),
  quit: vi.fn(),
  updating: false,
  handler: (_k: InstalledBundleTerminalKind) => Promise.resolve()
}))
vi.mock('electron', () => ({
  app: { isPackaged: true },
  BrowserWindow: class {},
  clipboard: { writeText: () => undefined }
}))
vi.mock('../../i18n/main-i18n', () => ({ translateMain: (_k: string, f: string) => f }))
vi.mock('../../window/activation/foreground-activation-policy', () => ({
  isWindowlessLaunch: () => false
}))
vi.mock('../../window/app-window-registry', () => ({
  mainWindow: () => ({ isDestroyed: () => false, webContents: { id: 7 } })
}))
vi.mock('../main-window/main-window-actions', () => ({
  showMessageBoxOnMainWindow: pm.box,
  quitFromUserCommand: pm.quit
}))
vi.mock('./installed-bundle-restart', () => ({
  installedBundleRestart: {
    invalidatePendingChecks: () => undefined,
    isReloadSuppressed: () => false
  },
  isQuittingOrUpdating: () => pm.updating,
  setInstalledBundleTerminalPromptHandler: (h: typeof pm.handler) => (pm.handler = h)
}))
import { mainProcessState } from '../main-process-state'
import {
  createMainWindowBundleRecovery,
  isCurrentRecoveryMainWindow
} from '../main-window/main-window-renderer-recovery-prompt'
afterEach(() => vi.useRealTimers())
function setup({
  inspect = () => Promise.resolve({ status: 'replaced' as const }),
  quitting = () => false,
  registerRelaunch = () => undefined,
  quitForRelaunch = () => Promise.resolve(),
  showTerminalPrompt,
  checkTimeoutMs
}: {
  inspect?: () => Promise<InstalledBundleRecoveryVerdict>
  quitting?: () => boolean
  registerRelaunch?: () => void
  quitForRelaunch?: () => Promise<void>
  showTerminalPrompt?: (kind: InstalledBundleTerminalKind) => Promise<void>
  checkTimeoutMs?: number
} = {}) {
  const counts = { relaunches: 0, quits: 0, resumes: 0, inspects: 0 }
  const prompts: InstalledBundleTerminalKind[] = []
  const gate = createInstalledBundleRestartGate({
    inspectInstalledBundle: () => {
      counts.inspects += 1
      return inspect()
    },
    isQuitting: quitting,
    registerRelaunch: () => {
      registerRelaunch()
      counts.relaunches += 1
    },
    quitForRelaunch: () => {
      counts.quits += 1
      return quitForRelaunch()
    },
    showTerminalPrompt: (kind) => {
      prompts.push(kind)
      return showTerminalPrompt ? showTerminalPrompt(kind) : Promise.resolve()
    },
    recordRendererExitBreadcrumb: () => undefined,
    checkTimeoutMs
  })
  gate.onReloadHoldReleased(() => {
    counts.resumes += 1
  })
  return { gate, counts, prompts }
}
const deferred = <T = InstalledBundleRecoveryVerdict>() => {
  let resolve: (v: T) => void = () => undefined
  return { promise: new Promise<T>((r) => (resolve = r)), resolve }
}
it('joins concurrent checks, resolves before quit cleanup, and releases replaced hold on veto', async () => {
  const inspect = deferred()
  const firstQuit = deferred<void>()
  let quitCalls = 0
  const { gate, counts } = setup({
    inspect: () => inspect.promise,
    quitForRelaunch: () => (++quitCalls === 1 ? firstQuit.promise : Promise.resolve())
  })
  const joined = Promise.all([gate.onRendererFailure(), gate.canRecoverRenderer()])
  inspect.resolve({ status: 'replaced' })
  // Resolves from disk verdict without awaiting quitForRelaunch cleanup.
  expect(await joined).toEqual([false, false])
  await gate.requestRestart()
  expect(counts).toEqual({ relaunches: 1, quits: 1, resumes: 0, inspects: 1 })
  expect(gate.isReloadSuppressed()).toBe(true)
  gate.onQuitAborted()
  expect(gate.isReloadSuppressed()).toBe(false)
  expect(counts.resumes).toBe(1)
  firstQuit.resolve()
  // The registered relaunch waits for the user's own quit; later deaths go back to reload recovery.
  expect(await gate.onRendererFailure()).toBe(true)
  expect(gate.isReloadSuppressed()).toBe(false)
  // Accepting the prompt quits again without registering a second relaunch.
  await gate.requestRestart()
  expect(counts).toMatchObject({ relaunches: 1, quits: 2, resumes: 1 })
  gate.onQuitAborted()
  expect(counts.resumes).toBe(2)
})

it('does not restart from a stat that resolves after a prompt restart was vetoed', async () => {
  const firstStat = deferred()
  const focusQuit = deferred<void>()
  let call = 0
  const { gate, counts } = setup({
    inspect: () => (++call === 1 ? firstStat.promise : Promise.resolve({ status: 'replaced' })),
    quitForRelaunch: () => focusQuit.promise
  })
  const exit = gate.onRendererFailure()
  const focusRestart = gate.requestRestart()
  await Promise.resolve()
  // Concurrent renderer death during focus restart is held and resumed when quit is vetoed.
  expect([gate.isReloadSuppressed(), await gate.canRecoverRenderer()]).toEqual([true, false])
  gate.onQuitAborted()
  focusQuit.resolve()
  await focusRestart
  firstStat.resolve({ status: 'replaced' })
  expect([await exit, gate.isReloadSuppressed()]).toEqual([true, false])
  expect(counts).toMatchObject({ relaunches: 1, quits: 1, resumes: 1 })
})

it('leaves reload recovery in charge when ok, quitting/updating preflight, or relaunch registration fails', async () => {
  const unchanged = setup({ inspect: () => Promise.resolve({ status: 'ok' }) })
  expect(await unchanged.gate.onRendererFailure()).toBe(true)
  expect(unchanged.counts).toMatchObject({ relaunches: 0, quits: 0, resumes: 0 })
  let quitting = false
  const quitDuringCheck = setup({
    quitting: () => {
      const value = quitting
      quitting = true
      return value
    }
  })
  expect([
    await quitDuringCheck.gate.onRendererFailure(),
    quitDuringCheck.counts.relaunches,
    quitDuringCheck.gate.isReloadSuppressed()
  ]).toEqual([true, 0, false])
  // Abortable updater preflight leaves recovery in charge without stranding dead renderers.
  const preflight = setup({ quitting: () => true })
  expect([await preflight.gate.canRecoverRenderer(), preflight.counts.inspects]).toEqual([true, 0])
  pm.updating = true
  const duringPreflight = isCurrentRecoveryMainWindow(7)
  mainProcessState.isQuitting = true
  expect([duringPreflight, isCurrentRecoveryMainWindow(7)]).toEqual([true, false])
  mainProcessState.isQuitting = pm.updating = false
  const failing = setup({
    registerRelaunch: () => {
      throw new Error('relaunch not registered')
    }
  })
  expect(await failing.gate.onRendererFailure()).toBe(true)
  expect(failing.counts).toMatchObject({ relaunches: 0, quits: 0, resumes: 1 })
  expect(failing.gate.isReloadSuppressed()).toBe(false)
  // Nothing was registered, so a later death may try again.
  expect(await failing.gate.onRendererFailure()).toBe(true)
  expect(failing.gate.isReloadSuppressed()).toBe(false)
})

it('clears the shared slot on 1s timeout, ignores late completions, and allows a fresh check', async () => {
  vi.useFakeTimers()
  const hung = deferred()
  let calls = 0
  const { gate, counts, prompts } = setup({
    checkTimeoutMs: 1_000,
    inspect: () =>
      ++calls === 1
        ? hung.promise
        : Promise.resolve({ status: 'incomplete', reason: 'missing-files' })
  })
  const joined = Promise.all([gate.onRendererFailure(), gate.canRecoverRenderer()])
  await vi.advanceTimersByTimeAsync(1_000)
  expect([await joined, counts.inspects]).toEqual([[true, true], 1])
  hung.resolve({ status: 'replaced' })
  await Promise.resolve()
  expect([counts.relaunches, counts.quits, prompts]).toEqual([0, 0, []])
  expect(await gate.canRecoverRenderer()).toBe(false)
  expect(counts.inspects).toBe(2)
  expect([gate.getTerminalHold(), prompts]).toEqual(['incomplete', ['incomplete']])
})

it('keeps terminalHold latched on quit veto and routes failed requestRestart revalidation to Quit', async () => {
  const missing: InstalledBundleRecoveryVerdict = { status: 'incomplete', reason: 'missing-files' }
  const { gate, counts, prompts } = setup({ inspect: () => Promise.resolve(missing) })
  expect(await gate.onRendererFailure()).toBe(false)
  expect([gate.getTerminalHold(), prompts]).toEqual(['incomplete', ['incomplete']])
  // Quit veto keeps terminalHold latched without synchronously reopening; next check reoffers Quit.
  gate.onQuitAborted()
  expect([gate.getTerminalHold(), gate.isReloadSuppressed(), counts.resumes]).toEqual([
    'incomplete',
    true,
    0
  ])
  expect(prompts).toEqual(['incomplete'])
  expect(await gate.canRecoverRenderer()).toBe(false)
  expect(prompts).toEqual(['incomplete', 'incomplete'])
  // requestRestart requires positive replaced revalidation; incomplete, stale, and timeout route to Quit.
  for (const verdict of [missing, { status: 'stale' as const }, null]) {
    vi.useFakeTimers()
    const reval = deferred()
    const r = setup({ checkTimeoutMs: 1_000, inspect: () => reval.promise })
    const clicks = Promise.all([r.gate.requestRestart(), r.gate.requestRestart()])
    await (verdict ? reval.resolve(verdict) : vi.advanceTimersByTimeAsync(1_000))
    await clicks
    expect(r.counts).toMatchObject({ relaunches: 0, quits: 0, inspects: 1 })
    expect([r.gate.getTerminalHold(), r.prompts]).toEqual(['incomplete', ['incomplete']])
    vi.useRealTimers()
  }
  // Invalidating pending checks on load success / window replacement drops delayed verdicts.
  const delayed = deferred()
  const inv = setup({ inspect: () => delayed.promise })
  const pending = inv.gate.onRendererFailure(() => true)
  inv.gate.invalidatePendingChecks()
  delayed.resolve({ status: 'replaced' })
  expect([
    await pending,
    inv.counts.relaunches,
    inv.counts.quits,
    inv.gate.getTerminalHold()
  ]).toEqual([true, 0, 0, null])
  // Real enqueuePrompt propagates rejection so terminalPromptShown resets and the next prompt succeeds.
  createMainWindowBundleRecovery()
  pm.box
    .mockRejectedValueOnce(new Error('dialog failed'))
    .mockResolvedValueOnce({ response: 0, checkboxChecked: false })
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
  const rejected = setup({
    inspect: () => Promise.resolve(missing),
    showTerminalPrompt: (k) => pm.handler(k)
  })
  expect(await rejected.gate.onRendererFailure()).toBe(false)
  await vi.waitFor(() => expect(warn).toHaveBeenCalledTimes(1))
  expect(await rejected.gate.canRecoverRenderer()).toBe(false)
  await vi.waitFor(() => expect(pm.quit).toHaveBeenCalledTimes(1))
  expect(pm.box).toHaveBeenCalledTimes(2)
  warn.mockRestore()
})
