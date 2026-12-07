import { afterEach, describe, expect, it, vi } from 'vitest'
import { DSH_LAUNCH_SPEC } from './dsh-acp-launch-spec'

const WINDOWS_HOME = 'C:\\Users\\me'
const DEFAULT_LOCAL_DSH_BIN =
  'C:\\Users\\me\\AppData\\Local\\Programs\\DeepSeek Harness\\resources\\runtime\\cli\\bin'
const DEFAULT_PROGRAM_FILES_DSH_BIN =
  'C:\\Program Files\\DeepSeek Harness\\resources\\runtime\\cli\\bin'
const DEFAULT_ROAMING_NPM = 'C:\\Users\\me\\AppData\\Roaming\\npm'

afterEach(() => {
  vi.restoreAllMocks()
})

describe('dshInstallDirectories on win32', () => {
  it('places desktop app dirs before case-insensitive APPDATA npm shim and profile fallback', () => {
    vi.spyOn(process, 'platform', 'get').mockReturnValue('win32')

    expect(
      DSH_LAUNCH_SPEC.installDirectories({
        env: { AppData: ' D:\\Roaming ' },
        homePath: WINDOWS_HOME
      })
    ).toEqual([
      DEFAULT_LOCAL_DSH_BIN,
      DEFAULT_PROGRAM_FILES_DSH_BIN,
      'D:\\Roaming\\npm',
      DEFAULT_ROAMING_NPM
    ])
  })

  it('deduplicates case- and slash-equivalent APPDATA paths while keeping the first spelling', () => {
    vi.spyOn(process, 'platform', 'get').mockReturnValue('win32')

    expect(
      DSH_LAUNCH_SPEC.installDirectories({
        env: { APPDATA: 'c:/users/me/appdata/roaming/' },
        homePath: WINDOWS_HOME
      })
    ).toEqual([
      DEFAULT_LOCAL_DSH_BIN,
      DEFAULT_PROGRAM_FILES_DSH_BIN,
      'c:\\users\\me\\appdata\\roaming\\npm'
    ])
  })

  it('ignores relative or blank APPDATA and skips invalid homePath defaults', () => {
    vi.spyOn(process, 'platform', 'get').mockReturnValue('win32')

    expect(
      DSH_LAUNCH_SPEC.installDirectories({ env: { APPDATA: 'npm' }, homePath: WINDOWS_HOME })
    ).toEqual([DEFAULT_LOCAL_DSH_BIN, DEFAULT_PROGRAM_FILES_DSH_BIN, DEFAULT_ROAMING_NPM])
    expect(
      DSH_LAUNCH_SPEC.installDirectories({ env: { appdata: '   ' }, homePath: WINDOWS_HOME })
    ).toEqual([DEFAULT_LOCAL_DSH_BIN, DEFAULT_PROGRAM_FILES_DSH_BIN, DEFAULT_ROAMING_NPM])

    expect(DSH_LAUNCH_SPEC.installDirectories({ env: {}, homePath: '' })).toEqual([
      DEFAULT_PROGRAM_FILES_DSH_BIN
    ])
    expect(
      DSH_LAUNCH_SPEC.installDirectories({
        env: { LOCALAPPDATA: 'D:\\Local', APPDATA: 'D:\\Roaming' },
        homePath: 'C:foo'
      })
    ).toEqual([
      'D:\\Local\\Programs\\DeepSeek Harness\\resources\\runtime\\cli\\bin',
      DEFAULT_PROGRAM_FILES_DSH_BIN,
      'D:\\Roaming\\npm'
    ])
  })

  it('preserves UNC APPDATA shares with forward or back slashes', () => {
    vi.spyOn(process, 'platform', 'get').mockReturnValue('win32')

    expect(
      DSH_LAUNCH_SPEC.installDirectories({
        env: { APPDATA: '//server/share/Roaming' },
        homePath: WINDOWS_HOME
      })
    ).toEqual([
      DEFAULT_LOCAL_DSH_BIN,
      DEFAULT_PROGRAM_FILES_DSH_BIN,
      '\\\\server\\share\\Roaming\\npm',
      DEFAULT_ROAMING_NPM
    ])
    expect(
      DSH_LAUNCH_SPEC.installDirectories({
        env: { APPDATA: '\\\\server\\share\\Roaming' },
        homePath: ''
      })
    ).toEqual([DEFAULT_PROGRAM_FILES_DSH_BIN, '\\\\server\\share\\Roaming\\npm'])
  })
})
