import { describe, expect, it } from 'vitest'
import { assertComputerKeyComboAllowed } from './computer-blocked-key-combos'
import { validateComputerProviderActionParams } from './computer-provider-action-validation'

describe('computer blocked key combo security boundary', () => {
  it('blocks system shortcuts padded with control or Unicode whitespace characters', async () => {
    expect(() => assertComputerKeyComboAllowed({}, 'ctrl+\u0085q', 'linux')).toThrow(
      /would quit the app/
    )
    expect(() => assertComputerKeyComboAllowed({}, '\u0085XF86PowerOff\u0085', 'linux')).toThrow(
      /would power off/
    )
    expect(() => assertComputerKeyComboAllowed({}, 'cmd+\u0085q', 'darwin')).toThrow(
      /would quit the app/
    )
    expect(() => assertComputerKeyComboAllowed({}, 'ctrl+shift+e\u200bsc', 'win32')).toThrow(
      /open Task Manager/
    )

    await expect(
      validateComputerProviderActionParams(
        'hotkey',
        { app: 'fixture', key: 'ctrl+\u0085q' },
        'linux'
      )
    ).rejects.toThrow(/Hotkey requires a modifier and one key/)
    await expect(
      validateComputerProviderActionParams(
        'hotkey',
        { app: 'fixture', key: 'ctrl+shift+e\u200bsc' },
        'win32'
      )
    ).rejects.toThrow(/Hotkey requires a modifier and one key/)
    await expect(
      validateComputerProviderActionParams(
        'pressKey',
        { app: 'fixture', key: '\u0085XF86PowerOff\u0085' },
        'linux'
      )
    ).rejects.toThrow(/Press-key accepts one key only/)
  })
})
