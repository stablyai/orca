import { afterEach, expect, it, vi } from 'vitest'
import { WINDOWS_SAFE_PATH_MAX_CHARS } from '../../../shared/shell/launch/windows-path-budget'
import { resetRegExeOutputDecodingForTests } from '../../windows/reg-exe-output-decoding'
import { readPersistedWindowsPathSegmentsAsync } from './windows-environment-path'

const { runProcess } = vi.hoisted(() => ({ runProcess: vi.fn() }))

vi.mock('@orca/process-host', () => ({ runProcess }))
// Server slots and the relay ship without the registry addon, so PATH comes from reg.exe.
vi.mock('./windows-path-registry-reader', () => ({ readWindowsPathRegistry: () => null }))
vi.mock('../../windows/windows-native-registry', () => ({
  loadWindowsNativeRegistry: () => {
    throw new Error("Cannot find module '@orca/windows-registry'")
  }
}))

const originalPlatform = process.platform

afterEach(() => {
  Object.defineProperty(process, 'platform', { value: originalPlatform, configurable: true })
  resetRegExeOutputDecodingForTests()
  vi.unstubAllEnvs()
  runProcess.mockReset()
})

it('decodes a cp936 PATH entry from the reg.exe fallback', async () => {
  Object.defineProperty(process, 'platform', { value: 'win32', configurable: true })
  // `C:\中文\bin` as reg.exe prints it on a cp936 console.
  const userPath = Buffer.concat([
    Buffer.from('\r\nHKEY_CURRENT_USER\\Environment\r\n    Path    REG_SZ    C:\\'),
    Buffer.from([0xd6, 0xd0, 0xce, 0xc4]),
    Buffer.from('\\bin\r\n\r\n')
  ])
  runProcess.mockImplementation(async ({ args }: { args: string[] }) =>
    args.includes('OEMCP')
      ? { code: 0, stdout: '    OEMCP    REG_SZ    936\r\n' }
      : {
          code: 0,
          stdout: '',
          stdoutBytes: args[1] === 'HKCU\\Environment' ? userPath : Buffer.alloc(0),
          stderr: '',
          timedOut: false
        }
  )

  expect(await readPersistedWindowsPathSegmentsAsync({ platform: 'win32', env: {} })).toEqual([
    'C:\\中文\\bin'
  ])
})

it('bounds oversized process.env PATH before spawning the reg.exe fallback', async () => {
  Object.defineProperty(process, 'platform', { value: 'win32', configurable: true })
  const segments = ['C:\\Windows\\System32']
  for (let i = 0; i < 600; i += 1) {
    segments.push(`C:\\tools\\entry-${i}-${'x'.repeat(50)}`)
  }
  const oversizedPath = segments.join(';')
  expect(oversizedPath.length).toBeGreaterThan(32_767)
  vi.stubEnv('PATH', oversizedPath)
  runProcess.mockResolvedValue({
    code: 0,
    stdout: '',
    stdoutBytes: Buffer.alloc(0),
    stderr: '',
    timedOut: false
  })

  await readPersistedWindowsPathSegmentsAsync({ platform: 'win32', env: {} })

  expect(runProcess).toHaveBeenCalled()
  for (const [options] of runProcess.mock.calls) {
    const passedPath = options.env?.PATH ?? options.env?.Path
    expect(typeof passedPath).toBe('string')
    expect(passedPath.length).toBeLessThanOrEqual(WINDOWS_SAFE_PATH_MAX_CHARS)
  }
})

it('bounds oversized process.env PATH for the OEMCP query when decoding non-UTF-8 reg.exe output', async () => {
  Object.defineProperty(process, 'platform', { value: 'win32', configurable: true })
  resetRegExeOutputDecodingForTests()
  const segments = ['C:\\Windows\\System32']
  for (let i = 0; i < 600; i += 1) {
    segments.push(`C:\\tools\\entry-${i}-${'x'.repeat(50)}`)
  }
  const oversizedPath = segments.join(';')
  expect(oversizedPath.length).toBeGreaterThan(32_767)
  vi.stubEnv('PATH', oversizedPath)
  const userPath = Buffer.concat([
    Buffer.from('\r\nHKEY_CURRENT_USER\\Environment\r\n    Path    REG_SZ    C:\\'),
    Buffer.from([0xd6, 0xd0, 0xce, 0xc4]),
    Buffer.from('\\bin\r\n\r\n')
  ])
  runProcess.mockImplementation(async ({ args }: { args: string[] }) =>
    args.includes('OEMCP')
      ? { code: 0, stdout: '    OEMCP    REG_SZ    936\r\n' }
      : {
          code: 0,
          stdout: '',
          stdoutBytes: args[1] === 'HKCU\\Environment' ? userPath : Buffer.alloc(0),
          stderr: '',
          timedOut: false
        }
  )

  expect(await readPersistedWindowsPathSegmentsAsync({ platform: 'win32', env: {} })).toEqual([
    'C:\\中文\\bin'
  ])
  const oemcpCall = runProcess.mock.calls.find(([options]) => options.args?.includes('OEMCP'))
  expect(oemcpCall).toBeDefined()
  const oemcpPath = oemcpCall?.[0]?.env?.PATH ?? oemcpCall?.[0]?.env?.Path
  expect(typeof oemcpPath).toBe('string')
  expect(oemcpPath.length).toBeLessThanOrEqual(WINDOWS_SAFE_PATH_MAX_CHARS)
})
