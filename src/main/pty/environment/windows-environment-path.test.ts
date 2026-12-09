import { afterEach, expect, it, vi } from 'vitest'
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
