import { afterEach, expect, it, vi } from 'vitest'
import type { InstalledBundleRecoveryVerdict } from './installed-bundle-replacement'
import {
  createInstalledBundleRestartGate,
  type InstalledBundleTerminalKind
} from './installed-bundle-restart-gate'

const promptMocks = vi.hoisted(() => ({
  showMessageBox: vi.fn(),
  quit: vi.fn(),
  handler: (_kind: InstalledBundleTerminalKind) => Promise.resolve()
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
vi.mock('../main-window/main-window-actions', () => ({
  showMessageBoxOnMainWindow: promptMocks.showMessageBox,
  quitFromUserCommand: promptMocks.quit
}))
vi.mock('./installed-bundle-restart', () => ({
  installedBundleRestart: {
    invalidatePendingChecks: () => undefined,
    isReloadSuppressed: () => false
  },
  isQuittingOrUpdating: () => false,
  setInstalledBundleTerminalPromptHandler: (h: typeof promptMocks.handler) => {
    promptMocks.handler = h
  }
}))

import { createMainWindowBundleRecovery } from '../main-window/main-window-renderer-recovery-prompt'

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

it('joins concurrent checks, resolves before quit cleanup, and releases replaced hold on veto', async () => {
  let resolveInspect: (verdict: InstalledBundleRecoveryVerdict) => void = () => undefined
  let finishQuitCleanup: () => void = () => undefined
  const { gate, counts } = setup({
    inspect: () => new Promise((resolve) => (resolveInspect = resolve)),
    quitForRelaunch: () => new Promise((resolve) => (finishQuitCleanup = resolve))
  })
  const joined = Promise.all([gate.onRendererFailure(), gate.canRecoverRenderer()])
  resolveInspect({ status: 'replaced' })
  // Resolves from disk verdict without awaiting quitForRelaunch cleanup.
  expect(await joined).toEqual([false, false])
  await gate.requestRestart()
  expect(counts).toEqual({ relaunches: 1, quits: 1, resumes: 0, inspects: 1 })
  expect(gate.isReloadSuppressed()).toBe(true)

  // Quit veto during cleanup releases reload hold; later deaths resume reload recovery.
  gate.onQuitAborted()
  expect(gate.isReloadSuppressed()).toBe(false)
  expect(counts.resumes).toBe(1)
  finishQuitCleanup()

  const later = setup({ inspect: () => Promise.resolve({ status: 'replaced' }) })
  expect(await later.gate.onRendererFailure()).toBe(false)
  later.gate.onQuitAborted()
  expect(await later.gate.onRendererFailure()).toBe(true)
  expect(later.gate.isReloadSuppressed()).toBe(false)
  await later.gate.requestRestart()
  expect(later.counts).toMatchObject({ relaunches: 1, quits: 2, resumes: 1 })
})

it('does not restart from a stat that resolves after a prompt restart was vetoed', async () => {
  let resolveFirstStat: (verdict: InstalledBundleRecoveryVerdict) => void = () => undefined
  let call = 0
  const { gate, counts } = setup({
    inspect: () =>
      ++call === 1
        ? new Promise((resolve) => (resolveFirstStat = resolve))
        : Promise.resolve({ status: 'replaced' })
  })
  const exit = gate.onRendererFailure()
  await gate.requestRestart()
  gate.onQuitAborted()
  resolveFirstStat({ status: 'replaced' })
  expect(await exit).toBe(true)
  expect(counts).toMatchObject({ relaunches: 1, quits: 1, resumes: 0 })
  expect(gate.isReloadSuppressed()).toBe(false)
})

it('leaves reload recovery in charge when ok, quitting meanwhile, or relaunch registration fails', async () => {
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
  expect(await quitDuringCheck.gate.onRendererFailure()).toBe(false)
  expect(quitDuringCheck.gate.isReloadSuppressed()).toBe(false)

  const failing = setup({
    registerRelaunch: () => {
      throw new Error('relaunch not registered')
    }
  })
  expect(await failing.gate.onRendererFailure()).toBe(true)
  expect(failing.counts).toMatchObject({ relaunches: 0, quits: 0, resumes: 1 })
  expect(await failing.gate.onRendererFailure()).toBe(true)
})

it('clears the shared slot on 1s timeout, ignores late completions, and allows a fresh check', async () => {
  vi.useFakeTimers()
  let resolveHungStat: (verdict: InstalledBundleRecoveryVerdict) => void = () => undefined
  let calls = 0
  const { gate, counts, prompts } = setup({
    checkTimeoutMs: 1_000,
    inspect: () =>
      ++calls === 1
        ? new Promise((resolve) => (resolveHungStat = resolve))
        : Promise.resolve({ status: 'incomplete', reason: 'missing-files' })
  })
  const joined = Promise.all([gate.onRendererFailure(), gate.canRecoverRenderer()])
  await vi.advanceTimersByTimeAsync(1_000)
  expect([await joined, counts.inspects]).toEqual([[true, true], 1])

  resolveHungStat({ status: 'replaced' })
  await Promise.resolve()
  expect([counts.relaunches, counts.quits, prompts]).toEqual([0, 0, []])
  expect(await gate.canRecoverRenderer()).toBe(false)
  expect([counts.inspects, gate.getTerminalHold(), prompts]).toEqual([
    2,
    'incomplete',
    ['incomplete']
  ])
})

it('keeps terminalHold latched on quit veto and routes failed requestRestart revalidation to Quit', async () => {
  const missing: InstalledBundleRecoveryVerdict = { status: 'incomplete', reason: 'missing-files' }
  const { gate, counts, prompts } = setup({ inspect: () => Promise.resolve(missing) })
  expect(await gate.onRendererFailure()).toBe(false)
  expect([gate.getTerminalHold(), prompts]).toEqual(['incomplete', ['incomplete']])

  // Quit veto keeps terminalHold latched without synchronously reopening; next check reoffers Quit.
  gate.onQuitAborted()
  expect(gate.getTerminalHold()).toBe('incomplete')
  expect(gate.isReloadSuppressed()).toBe(true)
  expect([counts.resumes, prompts]).toEqual([0, ['incomplete']])
  expect(await gate.canRecoverRenderer()).toBe(false)
  expect(prompts).toEqual(['incomplete', 'incomplete'])
  // requestRestart requires positive replaced revalidation; incomplete, stale, and timeout route to Quit.
  for (const verdict of [missing, { status: 'stale' as const }, null]) {
    vi.useFakeTimers()
    let resolveReval: (v: InstalledBundleRecoveryVerdict) => void = () => undefined
    const restart = setup({
      checkTimeoutMs: 1_000,
      inspect: () => new Promise((resolve) => (resolveReval = resolve))
    })
    const clicks = Promise.all([restart.gate.requestRestart(), restart.gate.requestRestart()])
    if (verdict) {
      resolveReval(verdict)
    } else {
      await vi.advanceTimersByTimeAsync(1_000)
    }
    await clicks
    expect({
      ...restart.counts,
      hold: restart.gate.getTerminalHold(),
      prompts: restart.prompts
    }).toEqual({
      relaunches: 0,
      quits: 0,
      resumes: 0,
      inspects: 1,
      hold: 'incomplete',
      prompts: ['incomplete']
    })
    vi.useRealTimers()
  }
  // Invalidating pending checks on load success / window replacement drops delayed verdicts.
  let resolveDelayed: (verdict: InstalledBundleRecoveryVerdict) => void = () => undefined
  const invalidated = setup({ inspect: () => new Promise((resolve) => (resolveDelayed = resolve)) })
  const pending = invalidated.gate.onRendererFailure(() => true)
  invalidated.gate.invalidatePendingChecks()
  resolveDelayed({ status: 'replaced' })
  expect([
    await pending,
    invalidated.counts.relaunches,
    invalidated.counts.quits,
    invalidated.gate.getTerminalHold()
  ]).toEqual([true, 0, 0, null])
  // Real enqueuePrompt propagates rejection so terminalPromptShown resets and the next prompt succeeds.
  createMainWindowBundleRecovery()
  promptMocks.showMessageBox
    .mockRejectedValueOnce(new Error('dialog failed'))
    .mockResolvedValueOnce({ response: 0, checkboxChecked: false })
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
  const rejected = setup({
    inspect: () => Promise.resolve(missing),
    showTerminalPrompt: (k) => promptMocks.handler(k)
  })
  expect(await rejected.gate.onRendererFailure()).toBe(false)
  await vi.waitFor(() => expect(warn).toHaveBeenCalledTimes(1))
  expect(await rejected.gate.canRecoverRenderer()).toBe(false)
  await vi.waitFor(() => expect(promptMocks.quit).toHaveBeenCalledTimes(1))
  expect(promptMocks.showMessageBox).toHaveBeenCalledTimes(2)
  warn.mockRestore()
})
