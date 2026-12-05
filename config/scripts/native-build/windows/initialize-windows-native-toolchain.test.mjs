import { describe, expect, it } from 'vitest'
import { parseWindowsCompilerEnvironment } from './initialize-windows-native-toolchain.mjs'

function compilerReceipt(vscmdVer) {
  return [
    'ORCA_WINDOWS_NATIVE_ENVIRONMENT',
    'VCINSTALLDIR=C:\\Program Files\\Microsoft Visual Studio\\18\\Community\\VC\\',
    `VSCMD_VER=${vscmdVer}`,
    'WindowsSDKVersion=10.0.26100.0',
    'VSCMD_ARG_TGT_ARCH=x64'
  ].join('\n')
}

describe('parseWindowsCompilerEnvironment', () => {
  it('accepts Visual Studio 2026 two-part VSCMD_VER 18.0', () => {
    expect(parseWindowsCompilerEnvironment(compilerReceipt('18.0'), 'x64').VSCMD_VER).toBe('18.0')
  })

  it('keeps a three-part compiler version', () => {
    expect(parseWindowsCompilerEnvironment(compilerReceipt('17.10.5'), 'x64').VSCMD_VER).toBe(
      '17.10.5'
    )
  })

  it('rejects a compiler version with one component', () => {
    expect(() => parseWindowsCompilerEnvironment(compilerReceipt('18'), 'x64')).toThrow(
      'Developer environment has an invalid compiler or Windows SDK version'
    )
  })
})
