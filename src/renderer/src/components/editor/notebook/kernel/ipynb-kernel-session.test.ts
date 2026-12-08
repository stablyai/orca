// @vitest-environment happy-dom
import { expect, it, vi } from 'vitest'
import type { KernelStartResult } from '../../../../../../shared/editor/notebooks/notebook-kernel-types'
import { runCells, selectEnvironment, trustNotebook } from './ipynb-kernel-session'
import { getSession, setEnvironment } from './ipynb-kernel-store'

const { startKernel, execute } = vi.hoisted(() => {
  const api = {
    startKernel: vi.fn(),
    execute: vi.fn(),
    onKernelFrame: () => () => {}
  }
  Object.assign(window, { api: { notebook: api } })
  return api
})

vi.mock('@/store/index', () => ({ useAppStore: { subscribe: () => () => {} } }))
vi.mock('sonner', () => ({ toast: { error: vi.fn() } }))

it('ignores the reply of a kernel start superseded by a newer interpreter pick', async () => {
  const filePath = '/project/analysis.ipynb'
  const replies: ((result: KernelStartResult) => void)[] = []
  startKernel.mockImplementation(
    () =>
      new Promise<KernelStartResult>((resolve) => {
        replies.push(resolve)
      })
  )
  trustNotebook(filePath)
  setEnvironment(filePath, { path: '/envs/a/bin/python', name: 'a' })

  const olderStart = runCells(filePath, [], null)
  await vi.waitFor(() => expect(startKernel).toHaveBeenCalledTimes(1))
  selectEnvironment(filePath, { path: '/envs/b/bin/python', name: 'b' })
  await vi.waitFor(() => expect(startKernel).toHaveBeenCalledTimes(2))
  await runCells(filePath, [{ key: 'cell', code: 'value = 1' }], null)
  const [olderReply, newerReply] = replies
  olderReply({ status: 'failed', detail: 'superseded' })
  await olderStart
  newerReply({ status: 'ready' })

  await vi.waitFor(() => expect(getSession(filePath).status).toBe('ready'))
  expect(execute).toHaveBeenCalledWith({ filePath, code: 'value = 1' })
})
