import { spawn, type ChildProcess } from 'node:child_process'
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { resolveProcessCwd } from './process-cwd'

// No in-process reader, so the cwd comes from lsof.
vi.mock('../../../shared/process-observation/darwin/libproc-addon', () => ({
  readLibprocProcessFilePath: async () => undefined
}))

let child: ChildProcess | undefined
let root: string | undefined

afterEach(() => {
  child?.kill('SIGKILL')
  if (root) {
    rmSync(root, { recursive: true, force: true })
  }
  vi.unstubAllEnvs()
})

it.runIf(process.platform === 'darwin')(
  'reads a non-ASCII cwd through lsof when Orca has no UTF-8 locale, as when started from the Dock',
  async () => {
    root = realpathSync(mkdtempSync(join(tmpdir(), 'orca-process-cwd-')))
    const cwd = join(root, '작업 폴더')
    mkdirSync(cwd)
    for (const name of ['LANG', 'LC_ALL', 'LC_CTYPE']) {
      vi.stubEnv(name, undefined)
    }
    child = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 60_000)'], {
      cwd,
      stdio: 'ignore'
    })

    await expect(resolveProcessCwd(child.pid!)).resolves.toBe(cwd)
  }
)
