import { mkdir, mkdtemp, realpath, rm, symlink } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import {
  shutdownNotebookKernelsUnder,
  trackRunningNotebookKernel
} from './running-notebook-kernels'

function track(cwd: string, python = 'python3', { exitsOnShutdown = true } = {}) {
  let exit: () => void = () => {}
  const exited = new Promise<void>((resolve) => {
    exit = resolve
  })
  const shutdown = vi.fn(() => {
    if (exitsOnShutdown) {
      exit()
    }
  })
  trackRunningNotebookKernel({ cwd, python, shutdown, exited })
  return { shutdown, exit }
}

describe('shutdownNotebookKernelsUnder', () => {
  it.each([
    ['cwd inside the workspace', '/work/wt1/notebooks/a', 'python3', true],
    ['interpreter in the workspace venv', '/elsewhere', '/work/wt1/.venv/bin/python', true],
    ['kernel outside the workspace', '/other/nb', '/usr/bin/python3', false]
  ])('%s', async (_name, cwd, python, stopped) => {
    const kernel = track(cwd, python)

    await shutdownNotebookKernelsUnder('/work/wt1')

    expect(kernel.shutdown).toHaveBeenCalledTimes(stopped ? 1 : 0)
  })

  it('forgets a kernel once it has exited', async () => {
    const kernel = track('/work/wt3/nb')
    kernel.exit()
    await Promise.resolve()

    await shutdownNotebookKernelsUnder('/work/wt3')

    expect(kernel.shutdown).not.toHaveBeenCalled()
  })

  it('waits for the kernels to exit', async () => {
    let called: () => void = () => {}
    const shutdownCalled = new Promise<void>((resolve) => {
      called = resolve
    })
    const kernel = track('/work/wt2/nb', 'python3', { exitsOnShutdown: false })
    kernel.shutdown.mockImplementation(called)
    let settled = false
    const done = shutdownNotebookKernelsUnder('/work/wt2').then(() => {
      settled = true
    })

    await shutdownCalled
    expect(settled).toBe(false)

    kernel.exit()
    await done
    expect(settled).toBe(true)
  })

  it('matches a workspace reached through a symlink', async () => {
    // Production tracks the realpath'd notebook folder as the kernel cwd.
    const base = await realpath(await mkdtemp(join(tmpdir(), 'orca-nb-kernels-')))
    try {
      const real = join(base, 'real')
      await mkdir(join(real, 'nb'), { recursive: true })
      await symlink(real, join(base, 'link'), 'junction')
      const kernel = track(join(real, 'nb'))

      await shutdownNotebookKernelsUnder(join(base, 'link'))

      expect(kernel.shutdown).toHaveBeenCalledTimes(1)
    } finally {
      await rm(base, { recursive: true, force: true })
    }
  })
})
