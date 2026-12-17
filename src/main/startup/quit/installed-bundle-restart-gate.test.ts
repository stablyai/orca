import { expect, it } from 'vitest'
import { createInstalledBundleRestartGate } from './installed-bundle-restart-gate'

function setup({
  replaced = true,
  quitting = () => false,
  registerRelaunch = () => undefined
}: {
  replaced?: boolean | Promise<boolean>
  quitting?: () => boolean
  registerRelaunch?: () => void
} = {}) {
  const counts = { relaunches: 0, quits: 0, resumes: 0 }
  const gate = createInstalledBundleRestartGate({
    isInstalledBundleReplaced: () => Promise.resolve(replaced),
    isQuitting: quitting,
    registerRelaunch: () => {
      registerRelaunch()
      counts.relaunches += 1
    },
    restartAfterExit: async (register) => {
      register()
      counts.quits += 1
    },
    quitForRelaunch: () => {
      counts.quits += 1
      return Promise.resolve()
    },
    recordRendererExitBreadcrumb: () => undefined
  })
  gate.onReloadHoldReleased(() => {
    counts.resumes += 1
  })
  return { gate, counts }
}

it('restarts once on a replaced bundle and holds back reloads until the quit is vetoed', async () => {
  const { gate, counts } = setup()
  await Promise.all([gate.onRendererExit(), gate.onRendererExit()])
  // A prompt accepted while that quit is still landing must not quit or register again.
  await gate.requestRestart()
  expect(counts).toEqual({ relaunches: 1, quits: 1, resumes: 0 })
  expect(gate.isReloadSuppressed()).toBe(true)

  gate.onQuitAborted()
  expect(gate.isReloadSuppressed()).toBe(false)
  expect(counts.resumes).toBe(1)
  // The registered relaunch waits for the user's own quit; later deaths go back to reload recovery.
  await gate.onRendererExit()
  expect(gate.isReloadSuppressed()).toBe(false)
  // Accepting the prompt quits again without registering a second relaunch.
  await gate.requestRestart()
  expect(counts).toEqual({ relaunches: 1, quits: 2, resumes: 1 })
  gate.onQuitAborted()
  expect(counts.resumes).toBe(1)
})

it('does not restart from a stat that resolves after a prompt restart was vetoed', async () => {
  let resolveStat: (replaced: boolean) => void = () => undefined
  const { gate, counts } = setup({
    replaced: new Promise<boolean>((resolve) => {
      resolveStat = resolve
    })
  })
  const exit = gate.onRendererExit()
  await gate.requestRestart()
  gate.onQuitAborted()
  resolveStat(true)
  await exit
  expect(counts).toEqual({ relaunches: 1, quits: 1, resumes: 0 })
  expect(gate.isReloadSuppressed()).toBe(false)
})

it('leaves reload recovery in charge when unchanged, quitting meanwhile, or the relaunch fails', async () => {
  const unchanged = setup({ replaced: false })
  await unchanged.gate.onRendererExit()
  expect(unchanged.counts).toEqual({ relaunches: 0, quits: 0, resumes: 0 })

  let quitting = false
  const quitDuringCheck = setup({
    quitting: () => {
      const value = quitting
      quitting = true
      return value
    }
  })
  await quitDuringCheck.gate.onRendererExit()
  expect(quitDuringCheck.counts).toEqual({ relaunches: 0, quits: 0, resumes: 0 })
  expect(quitDuringCheck.gate.isReloadSuppressed()).toBe(false)

  const failing = setup({
    registerRelaunch: () => {
      throw new Error('relaunch not registered')
    }
  })
  await failing.gate.onRendererExit()
  expect(failing.counts).toEqual({ relaunches: 0, quits: 0, resumes: 1 })
  expect(failing.gate.isReloadSuppressed()).toBe(false)
  // Nothing was registered, so a later death may try again.
  await failing.gate.onRendererExit()
  expect(failing.gate.isReloadSuppressed()).toBe(false)
})

it('keeps a vetoed chunk relaunch registered across a subsequent renderer exit', async () => {
  const { gate, counts } = setup()
  await gate.requestRestart(async (register) => register())
  gate.onQuitAborted()
  await gate.onRendererExit()
  expect(counts).toEqual({ relaunches: 1, quits: 0, resumes: 0 })
})

it('withdraws a pending automatic registration when another quit takes ownership', async () => {
  let quitting = false
  const { gate, counts } = setup({ quitting: () => quitting })
  const cleanup = Promise.withResolvers<void>()
  const recovery = gate.requestRestart(async (register) => {
    await cleanup.promise
    register()
  })
  quitting = true
  cleanup.resolve()
  await expect(recovery).rejects.toThrow()
  expect(counts.relaunches).toBe(0)
})
