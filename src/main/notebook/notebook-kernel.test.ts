import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import { describe, expect, it, vi } from 'vitest'
import { startNotebookKernel } from './notebook-kernel'

const { spawnProcess } = vi.hoisted(() => ({ spawnProcess: vi.fn() }))
vi.mock('../../../resources/notebook/kernel-bridge.py?asset&asarUnpack', () => ({
  default: 'kernel-bridge.py'
}))
vi.mock('@orca/process-host', () => ({ spawnProcess }))
vi.mock('@orca/process-host/process-tree-termination', () => ({
  forceTerminateProcessTree: vi.fn()
}))

describe('startNotebookKernel', () => {
  it('reports shutdown during startup as cancellation even if Python reports ready later', async () => {
    const child = Object.assign(new EventEmitter(), {
      stdin: new PassThrough(),
      stdout: new PassThrough(),
      stderr: new PassThrough()
    })
    spawnProcess.mockReturnValue(child)
    const { kernel, ready } = startNotebookKernel({
      python: 'python3',
      cwd: '/work',
      onFrame: vi.fn()
    })

    kernel.shutdown()
    child.stdout.write('{"type":"ready"}\n')

    await expect(ready).resolves.toEqual({ status: 'cancelled' })
    child.emit('close', 0)
  })
})
