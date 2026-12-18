import { afterEach, expect, it, vi } from 'vitest'
import type { InstalledBundleRecoveryVerdict } from './installed-bundle-replacement'
import {
  createInstalledBundleRestartGate,
  type InstalledBundleTerminalKind
} from './installed-bundle-restart-gate'

afterEach(() => {
  vi.useRealTimers()
})

function setup({
  inspect = () => Promise.resolve({ status: 'replaced' as const }),
  quitting = () => false,
  registerRelaunch = () => undefined,
  quitForRelaunch = () => Promise.resolve(),
  showTerminalPrompt = () => Promise.resolve(),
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
      return showTerminalPrompt(kind)
    },
    recordRendererExitBreadcrumb: () => undefined,
    ...(checkTimeoutMs === undefined ? {} : { checkTimeoutMs })
  })
  gate.onReloadHoldReleased(() => {
    counts.resumes += 1
  })
  return { gate, counts, prompts }
}

it('restarts once on a replaced bundle, joins concurrent failure checks, and releases on quit veto', async () => {
  let resolveInspect: (verdict: InstalledBundleRecoveryVerdict) => void = () => undefined
  const { gate, counts } = setup({
    inspect: () =>
      new Promise((resolve) => {
        resolveInspect = resolve
      })
  })
  const first = gate.onRendererFailure()
  const second = gate.canRecoverRenderer()
  resolveInspect({ status: 'replaced' })
  expect(await Promise.all([first, second])).toEqual([false, false])
  expect(counts.inspects).toBe(1)

  // A prompt accepted while that quit is still landing must not quit or register again.
  await gate.requestRestart()
  expect(counts).toEqual({ relaunches: 1, quits: 1, resumes: 0, inspects: 1 })
  expect(gate.isReloadSuppressed()).toBe(true)

  gate.onQuitAborted()
  expect(gate.isReloadSuppressed()).toBe(false)
  expect(counts.resumes).toBe(1)

  // After veto, the registered relaunch waits for the user's own quit; later deaths resume reload recovery.
  const later = setup({ inspect: () => Promise.resolve({ status: 'replaced' }) })
  expect(await later.gate.onRendererFailure()).toBe(false)
  later.gate.onQuitAborted()
  expect(await later.gate.onRendererFailure()).toBe(true)
  expect(later.gate.isReloadSuppressed()).toBe(false)
  // Accepting the prompt quits again without registering a second relaunch.
  await later.gate.requestRestart()
  expect(later.counts).toMatchObject({ relaunches: 1, quits: 2, resumes: 1 })
  later.gate.onQuitAborted()
  expect(later.counts.resumes).toBe(1)
})

it('resolves canRecoverRenderer from the disk verdict without awaiting quitForRelaunch cleanup', async () => {
  let finishQuitCleanup: () => void = () => undefined
  const { gate, counts } = setup({
    quitForRelaunch: () =>
      new Promise((resolve) => {
        finishQuitCleanup = resolve
      })
  })
  expect(await gate.canRecoverRenderer()).toBe(false)
  expect(gate.isReloadSuppressed()).toBe(true)
  expect(counts).toMatchObject({ relaunches: 1, quits: 1, resumes: 0 })

  // A quit veto during pending cleanup must release immediately.
  gate.onQuitAborted()
  expect(gate.isReloadSuppressed()).toBe(false)
  expect(counts.resumes).toBe(1)
  finishQuitCleanup()
})

it('does not restart from a stat that resolves after a prompt restart was vetoed', async () => {
  let resolveFirstStat: (verdict: InstalledBundleRecoveryVerdict) => void = () => undefined
  let call = 0
  const { gate, counts } = setup({
    inspect: () => {
      call += 1
      if (call === 1) {
        return new Promise((resolve) => {
          resolveFirstStat = resolve
        })
      }
      return Promise.resolve({ status: 'replaced' })
    }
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
  expect(quitDuringCheck.counts).toMatchObject({ relaunches: 0, quits: 0, resumes: 0 })
  expect(quitDuringCheck.gate.isReloadSuppressed()).toBe(false)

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
  let resolveHungStat: (verdict: InstalledBundleRecoveryVerdict) => void = () => undefined
  let calls = 0
  const { gate, counts, prompts } = setup({
    checkTimeoutMs: 1_000,
    inspect: () => {
      calls += 1
      if (calls === 1) {
        return new Promise((resolve) => {
          resolveHungStat = resolve
        })
      }
      return Promise.resolve({ status: 'incomplete', reason: 'missing-files' })
    }
  })

  const first = gate.onRendererFailure()
  const joined = gate.canRecoverRenderer()
  await vi.advanceTimersByTimeAsync(1_000)
  expect(await Promise.all([first, joined])).toEqual([true, true])
  expect(counts.inspects).toBe(1)

  // Late completion from the timed-out check must be ignored completely.
  resolveHungStat({ status: 'replaced' })
  await Promise.resolve()
  expect(counts).toMatchObject({ relaunches: 0, quits: 0 })
  expect(gate.isReloadSuppressed()).toBe(false)
  expect(prompts).toEqual([])

  // Shared slot was cleared immediately on timeout, so the next failure starts a fresh probe.
  expect(await gate.canRecoverRenderer()).toBe(false)
  expect(counts.inspects).toBe(2)
  expect(gate.getTerminalHold()).toBe('incomplete')
  expect(prompts).toEqual(['incomplete'])
})

it('keeps terminalHold latched on quit veto without reopening synchronously, then reoffers on demand', async () => {
  const { gate, counts, prompts } = setup({
    inspect: () => Promise.resolve({ status: 'incomplete', reason: 'missing-files' })
  })

  expect(await gate.onRendererFailure()).toBe(false)
  expect(gate.getTerminalHold()).toBe('incomplete')
  expect(gate.isReloadSuppressed()).toBe(true)
  expect(prompts).toEqual(['incomplete'])
  expect(counts).toMatchObject({ relaunches: 0, quits: 0, resumes: 0 })

  // Quit veto must NOT release reload hold or reopen the modal synchronously.
  gate.onQuitAborted()
  expect(gate.getTerminalHold()).toBe('incomplete')
  expect(gate.isReloadSuppressed()).toBe(true)
  expect(counts.resumes).toBe(0)
  expect(prompts).toEqual(['incomplete'])

  // Next on-demand failure or recovery check reoffers the Quit prompt without reloading.
  expect(await gate.canRecoverRenderer()).toBe(false)
  expect(prompts).toEqual(['incomplete', 'incomplete'])
})

it('latches quitting before requestRestart revalidation and routes incomplete installs to the Quit dialog', async () => {
  let resolveRevalidation: (verdict: InstalledBundleRecoveryVerdict) => void = () => undefined
  const { gate, counts, prompts } = setup({
    inspect: () =>
      new Promise((resolve) => {
        resolveRevalidation = resolve
      })
  })

  const firstClick = gate.requestRestart()
  // Second click while revalidation is pending must be ignored by the quitting latch.
  const secondClick = gate.requestRestart()
  resolveRevalidation({ status: 'incomplete', reason: 'missing-files' })
  await Promise.all([firstClick, secondClick])

  expect(counts).toEqual({ relaunches: 0, quits: 0, resumes: 0, inspects: 1 })
  expect(gate.getTerminalHold()).toBe('incomplete')
  expect(gate.isReloadSuppressed()).toBe(true)
  expect(prompts).toEqual(['incomplete'])
})
