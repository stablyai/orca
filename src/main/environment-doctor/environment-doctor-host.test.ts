import { afterEach, describe, expect, it, vi } from 'vitest'
import { runProcess } from '@orca/process-host'
import { createHostEnvironmentDoctorDeps } from './environment-doctor-host'

vi.mock('@orca/process-host', () => ({ runProcess: vi.fn(), runProcessSync: vi.fn() }))
vi.mock('../windows/windows-native-registry', () => ({
  loadWindowsNativeRegistry: () => ({
    HK: { CU: 1, LM: 2 },
    getRegistryKey: () => ({ OEMCP: { value: '936' } })
  })
}))

const realPlatform = process.platform
const gbk = Buffer.from('d6d0cec4', 'hex')

afterEach(() => {
  Object.defineProperty(process, 'platform', { value: realPlatform })
})

// Like the real host: bytes only when asked for; otherwise the same bytes read as UTF-8 text.
function mockSetupOutput(
  stdout: Buffer,
  stderr: Buffer,
  { stdoutTruncated = false, stderrTruncated = false } = {}
): void {
  vi.mocked(runProcess).mockImplementation(async (spec) => ({
    code: 3,
    signal: null,
    stdout: spec.captureStdoutAsBytes ? '' : stdout.toString('utf8'),
    ...(spec.captureStdoutAsBytes ? { stdoutBytes: stdout } : {}),
    stderr: spec.captureStderrAsBytes ? '' : stderr.toString('utf8'),
    ...(spec.captureStderrAsBytes ? { stderrBytes: stderr } : {}),
    timedOut: false,
    outputTruncated: stdoutTruncated || stderrTruncated,
    stdoutTruncated,
    stderrTruncated
  }))
}

describe('runSetupScript output', () => {
  it.each([
    {
      name: 'cmd.exe output in GBK on Windows',
      platform: 'win32' as const,
      stdout: Buffer.concat([Buffer.from('C:\\'), gbk, Buffer.from('\r\n')]),
      stderr: Buffer.concat([gbk, Buffer.from('\r\n')]),
      expected: { stdout: 'C:\\中文\r\n', stderr: '中文\r\n' }
    },
    {
      name: 'UTF-8 output on Windows as it is',
      platform: 'win32' as const,
      stdout: Buffer.from('中文\n'),
      stderr: Buffer.from('中文\n'),
      expected: { stdout: '中文\n', stderr: '中文\n' }
    },
    {
      name: 'the same GBK bytes off Windows as UTF-8 text',
      platform: 'linux' as const,
      stdout: gbk,
      stderr: gbk,
      expected: { stdout: gbk.toString('utf8'), stderr: gbk.toString('utf8') }
    },
    {
      name: 'a UTF-8 tail cut mid-character on Windows as UTF-8',
      platform: 'win32' as const,
      stdout: Buffer.from('中文 npm ERR!\n', 'utf8').subarray(1),
      stderr: Buffer.alloc(0),
      truncation: { stdoutTruncated: true },
      expected: { stdout: '文 npm ERR!\n', stderr: '' }
    },
    {
      name: 'an uncut GBK stderr whole when only stdout was cut',
      platform: 'win32' as const,
      stdout: Buffer.from('中文 npm ERR!\n', 'utf8').subarray(1),
      stderr: Buffer.from('b4cbcab1b2bbd3a6d3d00d0a', 'hex'),
      truncation: { stdoutTruncated: true },
      expected: { stdout: '文 npm ERR!\n', stderr: '此时不应有\r\n' }
    }
  ])('reads $name', async ({ platform, stdout, stderr, truncation, expected }) => {
    Object.defineProperty(process, 'platform', { value: platform })
    mockSetupOutput(stdout, stderr, truncation)

    const result = await createHostEnvironmentDoctorDeps().runSetupScript({
      worktreePath: process.cwd(),
      rootPath: process.cwd(),
      script: 'cd\nexit /b 3'
    })

    expect(result).toEqual({ code: 3, timedOut: false, ...expected })
  })
})
