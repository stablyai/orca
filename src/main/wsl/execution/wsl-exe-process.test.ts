import { expect, it, vi } from 'vitest'
import { runProcess } from '@orca/process-host'
import { parseWslDistros } from '../discovery/wsl-distro-list-output'
import { runWslExe, wslExeStdout } from './wsl-exe-process'

vi.mock('@orca/process-host', () => ({ runProcess: vi.fn(), runProcessSync: vi.fn() }))

const listed = (bytes: Buffer): string[] =>
  parseWslDistros(
    wslExeStdout({
      code: 0,
      signal: null,
      stdout: '',
      stdoutBytes: bytes,
      stderr: '',
      timedOut: false
    })
  )

// Measured on WSL 3.0.5: `wsl.exe --list --quiet` writes UTF-16LE with no BOM, also with WSL_UTF8 set.
it('keeps a distro name outside ASCII, whether wsl.exe wrote UTF-16LE or UTF-8', () => {
  expect(listed(Buffer.from('开发环境\r\nUbuntu\r\n', 'utf16le'))).toEqual(['开发环境', 'Ubuntu'])
  expect(listed(Buffer.from('开发环境\r\nUbuntu\r\n', 'utf8'))).toEqual(['开发环境', 'Ubuntu'])
})

it('keeps a distro name outside ASCII on the async wsl.exe path', async () => {
  const bytes = Buffer.from('开发环境\r\nUbuntu\r\n', 'utf16le')
  // Like the real host: bytes only when asked for; otherwise UTF-16LE read as UTF-8 text.
  vi.mocked(runProcess).mockImplementation(async (spec) => ({
    code: 0,
    signal: null,
    stdout: bytes.toString('utf8'),
    stdoutBytes: spec.captureStdoutAsBytes ? bytes : undefined,
    stderr: '',
    timedOut: false
  }))

  expect(parseWslDistros(await runWslExe(['--list', '--quiet']))).toEqual(['开发环境', 'Ubuntu'])
})
