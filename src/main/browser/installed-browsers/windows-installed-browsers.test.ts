import { describe, expect, it } from 'vitest'
import {
  parseStartMenuInternetDefaults,
  windowsCommandExecutable
} from './windows-installed-browsers'

const HKLM_ROOT = 'HKLM\\SOFTWARE\\Clients\\StartMenuInternet'

const REG_OUTPUT = [
  '',
  'HKEY_LOCAL_MACHINE\\SOFTWARE\\Clients\\StartMenuInternet',
  '    (기본값)    REG_SZ    IEXPLORE.EXE',
  '',
  'HKEY_LOCAL_MACHINE\\SOFTWARE\\Clients\\StartMenuInternet\\Aside',
  '    (기본값)    REG_SZ    Aside',
  '',
  'HKEY_LOCAL_MACHINE\\SOFTWARE\\Clients\\StartMenuInternet\\Aside\\DefaultIcon',
  '    (기본값)    REG_SZ    C:\\Program Files\\Aside\\Application\\Aside.exe,0',
  '',
  'HKEY_LOCAL_MACHINE\\SOFTWARE\\Clients\\StartMenuInternet\\Aside\\shell\\open\\command',
  '    (기본값)    REG_SZ    "C:\\Program Files\\Aside\\Application\\Aside.exe"',
  '',
  'HKEY_LOCAL_MACHINE\\SOFTWARE\\Clients\\StartMenuInternet\\Naver Whale',
  '    (기본값)    REG_SZ    네이버 웨일',
  '',
  'HKEY_LOCAL_MACHINE\\SOFTWARE\\Clients\\StartMenuInternet\\Naver Whale\\shell\\properties\\command',
  '    (기본값)    REG_SZ    "C:\\Program Files\\Naver\\Naver Whale\\Application\\whale.exe" --settings',
  '',
  'HKEY_LOCAL_MACHINE\\SOFTWARE\\Clients\\StartMenuInternet\\Naver Whale\\shell\\open\\command',
  '    (기본값)    REG_SZ    "C:\\Program Files\\Naver\\Naver Whale\\Application\\whale.exe"',
  '',
  'HKEY_LOCAL_MACHINE\\SOFTWARE\\Clients\\StartMenuInternet\\Unnamed',
  '    (값 설정 안 됨)    REG_SZ    (값 설정 안 됨)',
  '',
  'HKEY_LOCAL_MACHINE\\SOFTWARE\\Clients\\StartMenuInternet\\Unnamed\\shell\\open\\command',
  '    (기본값)    REG_EXPAND_SZ    %ProgramFiles%\\Unnamed\\unnamed.exe --new-window',
  '',
  'HKEY_LOCAL_MACHINE\\SOFTWARE\\Clients\\StartMenuInternet\\NoCommand',
  '    (기본값)    REG_SZ    No Command Browser',
  ''
].join('\r\n')

describe('parseStartMenuInternetDefaults', () => {
  it('pairs each browser key name with its open command, ignoring other verbs and the root', () => {
    expect(parseStartMenuInternetDefaults(REG_OUTPUT, HKLM_ROOT)).toEqual([
      {
        keyName: 'Aside',
        name: 'Aside',
        command: '"C:\\Program Files\\Aside\\Application\\Aside.exe"'
      },
      {
        keyName: 'Naver Whale',
        name: '네이버 웨일',
        command: '"C:\\Program Files\\Naver\\Naver Whale\\Application\\whale.exe"'
      },
      {
        keyName: 'Unnamed',
        name: 'Unnamed',
        command: '%ProgramFiles%\\Unnamed\\unnamed.exe --new-window'
      }
    ])
  })
})

describe('windowsCommandExecutable', () => {
  const env = { ProgramFiles: 'C:\\Program Files' }

  it('takes the quoted program and drops its arguments', () => {
    expect(
      windowsCommandExecutable('"C:\\Program Files\\Mozilla Firefox\\firefox.exe" -osint', env)
    ).toBe('C:\\Program Files\\Mozilla Firefox\\firefox.exe')
  })

  it('reads an unquoted program path that contains spaces up to .exe', () => {
    expect(
      windowsCommandExecutable('C:\\Program Files\\Internet Explorer\\iexplore.exe', env)
    ).toBe('C:\\Program Files\\Internet Explorer\\iexplore.exe')
  })

  it('expands environment variables before locating the program', () => {
    expect(windowsCommandExecutable('%ProgramFiles%\\Unnamed\\unnamed.exe --new-window', env)).toBe(
      'C:\\Program Files\\Unnamed\\unnamed.exe'
    )
  })

  it('returns null for a command that names no program', () => {
    expect(windowsCommandExecutable('"unterminated', env)).toBeNull()
    expect(windowsCommandExecutable('rundll32 url.dll,FileProtocolHandler', env)).toBeNull()
  })
})
