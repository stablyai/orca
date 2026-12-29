import { describe, expect, it } from 'vitest'
import { parseWindowsUninstallZcodeDirs } from './zcode-runtime-resolution'

describe('parseWindowsUninstallZcodeDirs', () => {
  it('resolves install dir from NSIS .ico DisplayIcon and UninstallString', () => {
    const stdout = [
      'HKEY_CURRENT_USER\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\268ce9e6-a30b-5890-ad18-d4b3ebba5377',
      '    DisplayName    REG_SZ    ZCode 3.15.1',
      '    UninstallString    REG_SZ    "D:\\ZCode\\Uninstall ZCode.exe" /currentuser',
      '    QuietUninstallString    REG_SZ    "D:\\ZCode\\Uninstall ZCode.exe" /currentuser /S',
      '    DisplayIcon    REG_SZ    D:\\ZCode\\uninstallerIcon.ico'
    ].join('\r\n')

    expect(parseWindowsUninstallZcodeDirs(stdout)).toEqual(['D:\\ZCode'])
  })

  it('strips quotes and positive or negative icon indices from DisplayIcon paths', () => {
    const stdout = [
      '    DisplayIcon    REG_SZ    "E:\\Apps\\ZCode\\ZCode.exe",0',
      '    DisplayIcon    REG_SZ    F:\\ZCode\\ZCode.exe,-101',
      '    DisplayIcon    REG_SZ    G:\\ZCode\\icon.dll,2',
      '    DisplayIcon    REG_SZ    "H:\\ZCode\\ZCode.exe,0"'
    ].join('\n')

    expect(parseWindowsUninstallZcodeDirs(stdout)).toEqual([
      'E:\\Apps\\ZCode',
      'F:\\ZCode',
      'G:\\ZCode',
      'H:\\ZCode'
    ])
  })

  it('normalizes InstallLocation and uses UninstallString while ignoring msiexec', () => {
    const stdout = [
      '    InstallLocation    REG_SZ    "D:\\ZCode\\"',
      '    InstallLocation    REG_SZ    E:\\',
      '    UninstallString    REG_SZ    "F:\\Custom ZCode\\Uninstall ZCode.exe" /currentuser',
      '    UninstallString    REG_SZ    G:\\Portable ZCode\\unins000.exe /SILENT',
      '    UninstallString    REG_SZ    MsiExec.exe /I{268CE9E6-A30B-5890-AD18-D4B3EBBA5377}',
      '    UninstallString    REG_SZ    C:\\Windows\\System32\\msiexec.exe /I{268CE9E6-A30B-5890-AD18-D4B3EBBA5377}',
      '    InstallLocation    REG_SZ    relative\\ZCode'
    ].join('\r\n')

    expect(parseWindowsUninstallZcodeDirs(stdout)).toEqual([
      'D:\\ZCode',
      'E:\\',
      'F:\\Custom ZCode',
      'G:\\Portable ZCode'
    ])
  })

  it('deduplicates the same directory across registry keys', () => {
    const stdout = [
      '    InstallLocation    REG_SZ    D:\\ZCode\\',
      '    DisplayIcon    REG_SZ    "d:\\zcode\\uninstallerIcon.ico",0',
      '    UninstallString    REG_SZ    "D:\\ZCode\\Uninstall ZCode.exe" /currentuser'
    ].join('\r\n')

    expect(parseWindowsUninstallZcodeDirs(stdout)).toEqual(['D:\\ZCode'])
  })
})
