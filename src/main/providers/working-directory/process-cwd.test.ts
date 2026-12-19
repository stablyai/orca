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
  vi.doUnmock('node:child_process')
  vi.doUnmock('node:fs/promises')
  vi.resetModules()
})

it('unescapes \\xNN byte sequences in lsof cwd output', async () => {
  const zwj = String.fromCodePoint(0x200d)
  const zwnj = String.fromCodePoint(0x200c)
  vi.resetModules()
  vi.doMock('node:fs/promises', () => ({
    readlink: async () => {
      throw new Error('ENOENT')
    }
  }))
  vi.doMock('node:child_process', () => ({
    execFile: (
      _file: string,
      _args: readonly string[],
      _options: object,
      callback: (error: Error | null, stdout: string) => void
    ) => {
      callback(null, 'p42\nn/tmp/🧑\\xe2\\x80\\x8d💻\\xe2\\x80\\x8c code\n')
    }
  }))

  const { resolveProcessCwd: resolveMockedCwd } = await import('./process-cwd')
  await expect(resolveMockedCwd(42)).resolves.toBe(`/tmp/🧑${zwj}💻${zwnj} code`)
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
    child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], {
      cwd,
      stdio: 'ignore'
    })

    await expect(resolveProcessCwd(child.pid!)).resolves.toBe(cwd)
  }
)
