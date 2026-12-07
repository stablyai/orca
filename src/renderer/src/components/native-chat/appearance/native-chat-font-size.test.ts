// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { getDefaultSettings } from '../../../../../shared/orca-profiles/constants'
import { useAppStore } from '../../../store/index'
import {
  nativeChatAppearanceStyle,
  selectNativeChatAppearanceSettings
} from './native-chat-appearance-style'
import { writeNativeChatFontSize } from './native-chat-font-size-write'

describe('per-window native chat font size', () => {
  const originalApi = window.api
  const originalState = useAppStore.getState()

  afterEach(() => {
    window.api = originalApi
    useAppStore.setState(originalState, true)
  })

  it('uses per-window ui.set in secondary windows and keeps global settings in main', async () => {
    const uiSet = vi.fn(async () => {})
    const updateSettings = vi.fn(async () => {})
    const baseSettings = {
      ...getDefaultSettings('/tmp'),
      nativeChatAppearance: { fontSize: 15 }
    }

    // Secondary window: steps local override and persists via ui.set without touching global settings.
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test populates only the ownership and ui.set fields read by writeNativeChatFontSize
    window.api = {
      ownership: { windowKind: 'workspace', windowKey: 'ws-1' },
      ui: { set: uiSet }
    } as unknown as typeof window.api
    useAppStore.setState({
      settings: baseSettings,
      nativeChatFontSize: 15,
      updateSettings
    })

    await writeNativeChatFontSize('increase')
    expect(useAppStore.getState().nativeChatFontSize).toBe(16)
    expect(uiSet).toHaveBeenCalledWith({ nativeChatFontSize: 16 })
    expect(updateSettings).not.toHaveBeenCalled()

    const secondaryStyle = nativeChatAppearanceStyle(
      selectNativeChatAppearanceSettings(baseSettings, useAppStore.getState().nativeChatFontSize)
    )
    const mainStyle = nativeChatAppearanceStyle(
      selectNativeChatAppearanceSettings(baseSettings, null)
    )
    expect(secondaryStyle['--chat-font-size']).toBe('16px')
    expect(mainStyle['--chat-font-size']).toBe('15px')

    // Main window: continues writing global nativeChatAppearance.fontSize via updateSettings.
    uiSet.mockClear()
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test populates only the ownership and ui.set fields read by writeNativeChatFontSize
    window.api = {
      ownership: { windowKind: 'main', windowKey: 'main' },
      ui: { set: uiSet }
    } as unknown as typeof window.api
    useAppStore.setState({
      settings: baseSettings,
      nativeChatFontSize: null,
      updateSettings
    })

    await writeNativeChatFontSize('increase')
    expect(updateSettings).toHaveBeenCalledWith({
      nativeChatAppearance: { fontSize: 16 }
    })
    expect(uiSet).not.toHaveBeenCalled()
  })
})
