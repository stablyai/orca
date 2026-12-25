import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { resetRegExeOutputDecodingForTests } from '../../windows/reg-exe-output-decoding'
import {
  readWslDistroRegistrations,
  readWslDistroRegistryId,
  readWslDistroRegistryIdShared
} from './wsl-distro-registry-id'

const { loadWindowsNativeRegistry, runProcess } = vi.hoisted(() => ({
  loadWindowsNativeRegistry: vi.fn(),
  runProcess: vi.fn()
}))

vi.mock('@orca/process-host', () => ({ runProcess }))
vi.mock('../../windows/windows-native-registry', () => ({ loadWindowsNativeRegistry }))

const originalPlatform = process.platform
const GUID = '11111111-2222-3333-4444-555555555555'

// `reg query <Lxss> /s`, with the name's bytes as reg.exe printed them.
function lxssDump(nameBytes: Buffer): Buffer {
  return Buffer.concat([
    Buffer.from(
      '\r\nHKEY_CURRENT_USER\\Software\\Microsoft\\Windows\\CurrentVersion\\Lxss\r\n' +
        `    DefaultDistribution    REG_SZ    {${GUID}}\r\n\r\n` +
        `HKEY_CURRENT_USER\\Software\\Microsoft\\Windows\\CurrentVersion\\Lxss\\{${GUID}}\r\n` +
        '    DistributionName    REG_SZ    '
    ),
    nameBytes,
    Buffer.from('\r\n    Version    REG_DWORD    0x2\r\n\r\n')
  ])
}

function regExePrints(dump: Buffer): void {
  runProcess.mockImplementation(async ({ args }: { args: string[] }) =>
    args.includes('OEMCP')
      ? { code: 0, stdout: '    OEMCP    REG_SZ    936\r\n' }
      : { code: 0, stdout: '', stdoutBytes: dump, stderr: '', timedOut: false }
  )
}

beforeEach(() => {
  Object.defineProperty(process, 'platform', { value: 'win32', configurable: true })
  resetRegExeOutputDecodingForTests()
})

afterEach(() => {
  Object.defineProperty(process, 'platform', { value: originalPlatform, configurable: true })
})

it('takes distro names from the registry addon, which keeps any character', async () => {
  // A console page cannot carry the emoji, so reg.exe prints it as '?'.
  regExePrints(lxssDump(Buffer.from('??Dev')))
  loadWindowsNativeRegistry.mockReturnValue({
    HK: { CU: 1, LM: 2 },
    getRegistryKey: (_root: number, path: string) =>
      path.endsWith(`\\{${GUID}}`)
        ? { DistributionName: { value: '🐧Dev' } }
        : { OEMCP: { value: '936' } }
  })

  expect(await readWslDistroRegistrations()).toEqual([{ id: GUID, distro: '🐧Dev', version: 2 }])
})

it('decodes a cp936 distro name from reg.exe where the addon is missing', async () => {
  regExePrints(lxssDump(Buffer.from([0xd6, 0xd0, 0xce, 0xc4])))
  loadWindowsNativeRegistry.mockImplementation(() => {
    throw new Error("Cannot find module '@orca/windows-registry'")
  })

  expect(await readWslDistroRegistrations()).toEqual([{ id: GUID, distro: '中文', version: 2 }])
})

it('asks the registry again when the first read ran past its limit', async () => {
  const stdout = lxssDump(Buffer.from('Ubuntu')).toString()
  const answers = [
    { code: null, stdout: '' },
    { code: 0, stdout }
  ]
  expect(
    await readWslDistroRegistryId('Ubuntu', async () => answers.shift() ?? { code: 1, stdout: '' })
  ).toBe(GUID)
})

it('does not hand a failed read to the next caller', async () => {
  const answers = [null, GUID]
  const read = async () => answers.shift() ?? null
  expect(await readWslDistroRegistryIdShared('Debian', () => 0, read)).toBeNull()
  expect(await readWslDistroRegistryIdShared('Debian', () => 0, read)).toBe(GUID)
})
