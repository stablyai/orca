import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ORCAD_MANAGED_ACTIVATION_ROOT_ENV } from '../../../shared/remote-runtime/serve-supervisor/orcad-managed-launch-env'
import { resetOpenSshDefaultShellCacheForTests } from '../../../shared/shell/launch/openssh-default-shell'
import { WINDOWS_REG_SZ } from '../../windows/windows-native-registry'
import type * as WindowsNativeRegistry from '../../windows/windows-native-registry'
import { resolveManagedSshHostLoginShell } from './managed-ssh-host-login-shell'

const { loadWindowsNativeRegistry, runProcessSync } = vi.hoisted(() => ({
  loadWindowsNativeRegistry: vi.fn(),
  runProcessSync: vi.fn()
}))

vi.mock('../../windows/windows-native-registry', async (importOriginal) => {
  const actual = await importOriginal<typeof WindowsNativeRegistry>()
  return {
    ...actual,
    loadWindowsNativeRegistry
  }
})

vi.mock('@orca/process-host', () => ({ runProcessSync }))

const originalPlatform = process.platform
const managedEnv = { [ORCAD_MANAGED_ACTIVATION_ROOT_ENV]: 'C:\\Users\\test\\.orca\\server' }

// Real CP936 (GBK) bytes emitted by reg.exe for "测试": 0xb2 0xe2 0xca 0xd4.
const CP936_TEST_SHELL_BYTES = Buffer.concat([
  Buffer.from(
    '\r\nHKEY_LOCAL_MACHINE\\SOFTWARE\\OpenSSH\r\n    DefaultShell    REG_SZ    C:\\Users\\',
    'ascii'
  ),
  Buffer.from([0xb2, 0xe2, 0xca, 0xd4]),
  Buffer.from('\\pwsh.exe\r\n\r\n', 'ascii')
])

describe('resolveManagedSshHostLoginShell', () => {
  beforeEach(() => {
    Object.defineProperty(process, 'platform', { value: 'win32', configurable: true })
    resetOpenSshDefaultShellCacheForTests()
    loadWindowsNativeRegistry.mockReset()
    runProcessSync.mockReset()
  })

  afterEach(() => {
    Object.defineProperty(process, 'platform', { value: originalPlatform, configurable: true })
  })

  it('reads non-ASCII DefaultShell from the native Windows registry in UTF-16 when available', () => {
    // "学习" in GBK (0xd1 0xa7 0xcf 0xb0) is also valid UTF-8, so only native UTF-16 avoids ambiguity.
    const expectedPath = 'C:\\Users\\学习\\pwsh.exe'
    loadWindowsNativeRegistry.mockReturnValue({
      HK: { CU: 0x80000001, LM: 0x80000002 },
      getRegistryKey: vi.fn().mockReturnValue({
        DefaultShell: { name: 'DefaultShell', type: WINDOWS_REG_SZ, value: expectedPath }
      })
    })

    const resolved = resolveManagedSshHostLoginShell(
      managedEnv,
      (candidate) => candidate === expectedPath
    )

    expect(resolved).toBe(expectedPath)
    expect(runProcessSync).not.toHaveBeenCalled()
  })

  it('falls back to reg.exe with CP936 OEM decoding when the native registry addon is unavailable', () => {
    const expectedPath = 'C:\\Users\\测试\\pwsh.exe'
    loadWindowsNativeRegistry.mockImplementation(() => {
      throw new Error("Cannot find module '@orca/windows-registry'")
    })
    runProcessSync
      .mockReturnValueOnce({
        code: 0,
        signal: null,
        stdout: '',
        stdoutBytes: CP936_TEST_SHELL_BYTES,
        stderr: '',
        timedOut: false
      })
      .mockReturnValueOnce({
        code: 0,
        signal: null,
        stdout:
          '\r\nHKEY_LOCAL_MACHINE\\SYSTEM\\CurrentControlSet\\Control\\Nls\\CodePage\r\n    OEMCP    REG_SZ    936\r\n\r\n',
        stderr: '',
        timedOut: false
      })

    const resolved = resolveManagedSshHostLoginShell(
      managedEnv,
      (candidate) => candidate === expectedPath
    )

    expect(resolved).toBe(expectedPath)
  })

  it('treats an absent OpenSSH registry key as unset without spawning reg.exe', () => {
    loadWindowsNativeRegistry.mockReturnValue({
      HK: { CU: 0x80000001, LM: 0x80000002 },
      getRegistryKey: vi.fn().mockReturnValue(null)
    })

    expect(resolveManagedSshHostLoginShell(managedEnv, () => true)).toBeUndefined()
    expect(runProcessSync).not.toHaveBeenCalled()
  })

  it('rejects non-PowerShell DefaultShell values read from the native registry', () => {
    loadWindowsNativeRegistry.mockReturnValue({
      HK: { CU: 0x80000001, LM: 0x80000002 },
      getRegistryKey: vi.fn().mockReturnValue({
        defaultshell: {
          name: 'defaultshell',
          type: WINDOWS_REG_SZ,
          value: 'C:\\Windows\\System32\\cmd.exe'
        }
      })
    })

    expect(resolveManagedSshHostLoginShell(managedEnv, () => true)).toBeUndefined()
    expect(runProcessSync).not.toHaveBeenCalled()
  })
})
