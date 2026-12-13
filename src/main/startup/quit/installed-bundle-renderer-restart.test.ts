import { expect, it } from 'vitest'
import { createInstalledBundleRendererRestart } from './installed-bundle-renderer-restart'

function setup(replaced: boolean, restart: () => Promise<void> = () => Promise.resolve()) {
  let restarts = 0
  const gate = createInstalledBundleRendererRestart({
    isInstalledBundleReplaced: () => Promise.resolve(replaced),
    isQuitting: () => false,
    restart: () => {
      restarts += 1
      return restart()
    },
    recordBreadcrumb: () => undefined
  })
  return { gate, restarts: () => restarts }
}

it('restarts once and holds back reloads after the main renderer dies on a replaced bundle', async () => {
  const { gate, restarts } = setup(true)
  await Promise.all([gate.onRendererGone(), gate.onRendererGone()])
  await gate.onRendererGone()
  expect(restarts()).toBe(1)
  expect(gate.isRestartPending()).toBe(true)
})

it('leaves reload recovery in charge when the bundle is unchanged or the relaunch fails', async () => {
  const unchanged = setup(false)
  await unchanged.gate.onRendererGone()
  expect(unchanged.restarts()).toBe(0)
  expect(unchanged.gate.isRestartPending()).toBe(false)

  const failing = setup(true, () => Promise.reject(new Error('relaunch not registered')))
  await failing.gate.onRendererGone()
  expect(failing.restarts()).toBe(1)
  expect(failing.gate.isRestartPending()).toBe(false)
})
