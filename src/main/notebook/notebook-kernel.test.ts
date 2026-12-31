import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { runProcess } from '@orca/process-host'
import { expect, it, vi } from 'vitest'
import { venvInterpreterSegments } from '#shared/editor/notebooks/notebook-venv-location'
import { startNotebookKernel } from './notebook-kernel'

vi.mock('../../../resources/notebook/kernel-bridge.py?asset&asarUnpack', async () => {
  const { resolve } = await import('node:path')
  return { default: resolve('resources/notebook/kernel-bridge.py') }
})

// Stands in for Jupyter, which CI does not install: a cell is one real shell command.
const JUPYTER_CLIENT_MANAGER = `
import os, subprocess

class KernelManager:
    def start_kernel(self, env=None):
        self.env = env or dict(os.environ)
    def client(self):
        return self
    def start_channels(self):
        pass
    def wait_for_ready(self, timeout):
        pass
    def is_alive(self):
        return True
    def shutdown_kernel(self, now):
        pass
    def execute_interactive(self, code, allow_stdin, output_hook):
        run = subprocess.run(code, shell=True, env=self.env, stdout=subprocess.PIPE, text=True)
        content = {"name": "stdout", "text": run.stdout.strip()}
        output_hook({"header": {"msg_type": "stream"}, "content": content})
        return {"content": {"status": "ok", "execution_count": 1}}
`

// Regression: a `!pip install` cell changed the first Python on PATH instead of the notebook's environment.
it("runs a cell's shell commands with the notebook's virtual environment", async () => {
  const windows = process.platform === 'win32'
  const dir = await realpath(await mkdtemp(join(tmpdir(), 'orca-nb-shell-')))
  try {
    const venv = join(dir, '.venv')
    const python = join(venv, ...venvInterpreterSegments(windows))
    await runProcess({
      program: windows ? 'python' : 'python3',
      args: ['-m', 'venv', '--without-pip', venv]
    })
    const purelib = await runProcess({
      program: python,
      args: ['-c', 'import sysconfig; print(sysconfig.get_path("purelib"))']
    })
    const sitePackages = purelib.stdout.trim()
    await mkdir(join(sitePackages, 'jupyter_client'))
    await writeFile(join(sitePackages, 'ipykernel.py'), '')
    await writeFile(join(sitePackages, 'jupyter_client', '__init__.py'), '')
    await writeFile(join(sitePackages, 'jupyter_client', 'kernelspec.py'), 'KernelSpec = dict\n')
    await writeFile(join(sitePackages, 'jupyter_client', 'manager.py'), JUPYTER_CLIENT_MANAGER)

    let printed: unknown
    let finish: () => void = () => {}
    const done = new Promise<void>((resolve) => {
      finish = resolve
    })
    const { kernel, ready, exited } = startNotebookKernel({
      python,
      cwd: dir,
      onFrame: (frame) => {
        if (frame.type === 'stream') {
          printed = frame.content.text
        } else if (frame.type === 'done' || frame.type === 'exit') {
          finish()
        }
      }
    })
    expect(await ready).toEqual({ status: 'ready' })
    kernel.execute('python -c "import sys; print(sys.prefix)"')
    await done
    kernel.shutdown()
    await exited

    expect(printed).toBe(venv)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})
