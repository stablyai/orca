import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { WINDOWS_SAFE_PATH_MAX_CHARS } from '../../shared/shell/launch/windows-path-budget'
import { decodeRegExeOutput, resetRegExeOutputDecodingForTests } from './reg-exe-output-decoding'

const { loadWindowsNativeRegistry, runProcess } = vi.hoisted(() => ({
  loadWindowsNativeRegistry: vi.fn(),
  runProcess: vi.fn()
}))

vi.mock('./windows-native-registry', () => ({ loadWindowsNativeRegistry }))
vi.mock('@orca/process-host', () => ({ runProcess }))

const originalPlatform = process.platform
const oemcp936 = {
  code: 0,
  stdout:
    '\r\nHKEY_LOCAL_MACHINE\\SYSTEM\\CurrentControlSet\\Control\\Nls\\CodePage\r\n    OEMCP    REG_SZ    936\r\n\r\n'
}
// 中文 in GBK: not valid UTF-8.
const gbkName = Buffer.from([0xd6, 0xd0, 0xce, 0xc4])

beforeEach(() => {
  Object.defineProperty(process, 'platform', { value: 'win32', configurable: true })
  resetRegExeOutputDecodingForTests()
  // Server slots and the relay ship without the registry addon.
  loadWindowsNativeRegistry.mockImplementation(() => {
    throw new Error("Cannot find module '@orca/windows-registry'")
  })
  runProcess.mockReset()
})

afterEach(() => {
  Object.defineProperty(process, 'platform', { value: originalPlatform, configurable: true })
  vi.unstubAllEnvs()
})

it('decodes cp936 output with the OEM page that reg.exe names', async () => {
  runProcess.mockResolvedValue(oemcp936)

  expect(await decodeRegExeOutput(gbkName)).toBe('中文')
})

it('reads UTF-8 from a reg.exe that inherited a chcp 65001 console', async () => {
  runProcess.mockResolvedValue(oemcp936)

  expect(await decodeRegExeOutput(Buffer.from('开发环境', 'utf8'))).toBe('开发环境')
})

it('leaves ASCII output unchanged without asking for the page', async () => {
  expect(await decodeRegExeOutput(Buffer.from('Ubuntu\r\n'))).toBe('Ubuntu\r\n')
  expect(runProcess).not.toHaveBeenCalled()
})

it('asks again after a failed page lookup instead of caching the failure', async () => {
  runProcess.mockResolvedValueOnce({ code: null, stdout: '' }).mockResolvedValue(oemcp936)

  expect(await decodeRegExeOutput(gbkName)).not.toBe('中文')
  expect(await decodeRegExeOutput(gbkName)).toBe('中文')
})

it('takes the page from the registry addon when it is installed', async () => {
  loadWindowsNativeRegistry.mockReturnValue({
    HK: { CU: 1, LM: 2 },
    getRegistryKey: () => ({ OEMCP: { value: '936' } })
  })

  expect(await decodeRegExeOutput(gbkName)).toBe('中文')
  expect(runProcess).not.toHaveBeenCalled()
})

it('bounds oversized process.env PATH before spawning reg.exe for OEMCP', async () => {
  const segments = ['C:\\Windows\\System32']
  for (let i = 0; i < 600; i += 1) {
    segments.push(`C:\\tools\\entry-${i}-${'x'.repeat(50)}`)
  }
  const oversizedPath = segments.join(';')
  expect(oversizedPath.length).toBeGreaterThan(32_767)
  vi.stubEnv('PATH', oversizedPath)
  runProcess.mockResolvedValue(oemcp936)

  expect(await decodeRegExeOutput(gbkName)).toBe('中文')

  const [options] = runProcess.mock.calls[0] ?? []
  const passedPath = options?.env?.PATH ?? options?.env?.Path
  expect(typeof passedPath).toBe('string')
  expect(passedPath.length).toBeLessThanOrEqual(WINDOWS_SAFE_PATH_MAX_CHARS)
})
