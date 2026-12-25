// @vitest-environment happy-dom
import { expect, it, vi } from 'vitest'

const { startKernel, execute, backendReadyListeners } = vi.hoisted(() => {
  const backendReadyListeners: ((incarnation: string) => void)[] = []
  const api = {
    notebook: {
      startKernel: vi.fn(),
      execute: vi.fn(),
      interrupt: vi.fn(),
      shutdownKernel: vi.fn(),
      onKernelFrame: () => () => {}
    },
    agentStatus: {
      onBackendReady: (cb: (incarnation: string) => void) => {
        backendReadyListeners.push(cb)
        return () => {}
      }
    }
  }
  Object.assign(window, { api })
  return { ...api.notebook, backendReadyListeners }
})

vi.mock('@/store/index', () => ({ useAppStore: { subscribe: () => () => {} } }))
vi.mock('sonner', () => ({ toast: { error: vi.fn() } }))

import { runCells, trustNotebook } from './ipynb-kernel-session'
import { getSession, setEnvironment } from './ipynb-kernel-store'

it('marks ready notebook sessions dead on backend restart and lets a rerun start a new kernel', async () => {
  const active = '/project/running.ipynb'
  const idle = '/project/idle.ipynb'
  startKernel.mockResolvedValue({ status: 'ready' })
  trustNotebook(active)
  trustNotebook(idle)
  setEnvironment(active, { path: '/envs/a/bin/python', name: 'a' })

  await runCells(active, [{ key: 'c1', code: 'sleep(60)' }], null)
  expect(getSession(active).status).toBe('ready')
  expect(getSession(active).runs.c1?.finishedAt).toBeNull()
  expect(getSession(idle).status).toBe('off')

  backendReadyListeners.forEach((cb) => cb('inc-2'))

  expect(getSession(active).status).toBe('dead')
  expect(getSession(active).runs.c1?.finishedAt).not.toBeNull()
  expect(getSession(idle).status).toBe('off')

  await runCells(active, [{ key: 'c2', code: 'x = 1' }], null)
  expect(startKernel).toHaveBeenCalledTimes(2)
  expect(getSession(active).status).toBe('ready')
  expect(execute).toHaveBeenLastCalledWith({ filePath: active, code: 'x = 1' })
})
