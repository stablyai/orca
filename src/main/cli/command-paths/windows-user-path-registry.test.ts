import { afterEach, describe, expect, it } from 'vitest'
import { setMainUiLanguage } from '../../i18n/main-i18n'
import {
  WINDOWS_REG_DWORD,
  type WindowsNativeRegistryModule
} from '../../windows/windows-native-registry'
import { WindowsUserPathRegistryReader } from './windows-user-path-registry'

function createRegistry(
  getRegistryKey: WindowsNativeRegistryModule['getRegistryKey']
): () => Promise<WindowsNativeRegistryModule> {
  return async () => ({
    HK: { CU: 0x80000001, LM: 0x80000002 },
    getRegistryKey
  })
}

describe('WindowsUserPathRegistryReader localization', () => {
  afterEach(async () => {
    await setMainUiLanguage('en')
  })

  it('returns English fallbacks for all registry error paths by default', async () => {
    const nonWindows = new WindowsUserPathRegistryReader({ platform: 'darwin' })
    expect(await nonWindows.read()).toEqual({
      state: 'unknown',
      detail: 'The Windows user PATH registry is only available on Windows.'
    })

    const missingKey = new WindowsUserPathRegistryReader({
      platform: 'win32',
      registryLoader: createRegistry(() => null)
    })
    expect(await missingKey.read()).toEqual({
      state: 'unknown',
      detail: 'Quibo could not read the Windows user PATH registry key.'
    })

    const unsupportedFormat = new WindowsUserPathRegistryReader({
      platform: 'win32',
      registryLoader: createRegistry(() => ({
        Path: { name: 'Path', type: WINDOWS_REG_DWORD, value: 42 }
      }))
    })
    expect(await unsupportedFormat.read()).toEqual({
      state: 'unknown',
      detail: 'The Windows user PATH registry value has an unsupported format.'
    })

    const thrownRead = new WindowsUserPathRegistryReader({
      platform: 'win32',
      registryLoader: async () => {
        throw new Error('native load failure')
      }
    })
    expect(await thrownRead.read()).toEqual({
      state: 'unknown',
      detail: 'Quibo could not read the Windows user PATH registry value.'
    })
  })

  it('evaluates localized error messages live when main UI language changes', async () => {
    const nonWindows = new WindowsUserPathRegistryReader({ platform: 'linux' })
    const missingKey = new WindowsUserPathRegistryReader({
      platform: 'win32',
      registryLoader: createRegistry(() => null)
    })
    const unsupportedFormat = new WindowsUserPathRegistryReader({
      platform: 'win32',
      registryLoader: createRegistry(() => ({
        Path: { name: 'Path', type: WINDOWS_REG_DWORD, value: 42 }
      }))
    })
    const thrownRead = new WindowsUserPathRegistryReader({
      platform: 'win32',
      registryLoader: async () => {
        throw new Error('registry failure')
      }
    })

    await setMainUiLanguage('zh-Hant')

    expect(await nonWindows.read()).toEqual({
      state: 'unknown',
      detail: 'Windows 使用者 PATH 登錄僅適用於 Windows。'
    })
    expect(await missingKey.read()).toEqual({
      state: 'unknown',
      detail: 'Quibo 無法讀取 Windows 使用者 PATH 登錄機碼。'
    })
    expect(await unsupportedFormat.read()).toEqual({
      state: 'unknown',
      detail: 'Windows 使用者 PATH 登錄值的格式不受支援。'
    })
    expect(await thrownRead.read()).toEqual({
      state: 'unknown',
      detail: 'Quibo 無法讀取 Windows 使用者 PATH 登錄值。'
    })

    await setMainUiLanguage('en')

    expect(await nonWindows.read()).toEqual({
      state: 'unknown',
      detail: 'The Windows user PATH registry is only available on Windows.'
    })
    expect(await missingKey.read()).toEqual({
      state: 'unknown',
      detail: 'Quibo could not read the Windows user PATH registry key.'
    })
  })
})
