import { describe, expect, it } from 'vitest'
import { findKeybindingConflicts } from '../../../../../shared/keybindings/formatting'
import { keybindingMatchesAction } from '../../../../../shared/keybindings/matching'
import { nativeChatAppearanceStyle } from './native-chat-appearance-style'
import { chatWidthDirectionForEvent, stepNativeChatWidth } from './native-chat-width'

describe('stepNativeChatWidth', () => {
  it('switches comfortable mode into wide mode stepped from 736px', () => {
    expect(stepNativeChatWidth(undefined, 'widen')).toEqual({
      width: 'wide',
      wideWidth: 800
    })
    expect(stepNativeChatWidth({ width: 'comfortable' }, 'narrow')).toEqual({
      width: 'wide',
      wideWidth: 672
    })
  })

  it('steps wide mode in 64px increments, clamps to 480-4000, and omits default 960', () => {
    expect(stepNativeChatWidth({ width: 'wide' }, 'widen')).toEqual({
      width: 'wide',
      wideWidth: 1024
    })
    expect(stepNativeChatWidth({ width: 'wide', wideWidth: 896 }, 'widen')).toEqual({
      width: 'wide'
    })
    expect(stepNativeChatWidth({ width: 'wide', wideWidth: 500 }, 'narrow')).toEqual({
      width: 'wide',
      wideWidth: 480
    })
    expect(stepNativeChatWidth({ width: 'wide', wideWidth: 3980 }, 'widen')).toEqual({
      width: 'wide',
      wideWidth: 4000
    })
  })

  it('keeps full mode on widen and narrows from measured width or saved wideWidth', () => {
    expect(stepNativeChatWidth({ width: 'full', wideWidth: 1200 }, 'widen', 1400)).toEqual({
      width: 'full',
      wideWidth: 1200
    })
    expect(stepNativeChatWidth({ width: 'full', wideWidth: 1200 }, 'narrow', 1400)).toEqual({
      width: 'wide',
      wideWidth: 1336
    })
    expect(stepNativeChatWidth({ width: 'full', wideWidth: 1200 }, 'narrow', null)).toEqual({
      width: 'wide',
      wideWidth: 1136
    })
  })

  it('preserves unrelated appearance keys across steps', () => {
    expect(stepNativeChatWidth({ width: 'wide', fontSize: 15, lineHeight: 1.8 }, 'widen')).toEqual({
      width: 'wide',
      wideWidth: 1024,
      fontSize: 15,
      lineHeight: 1.8
    })
  })
})

describe('nativeChatAppearanceStyle custom wideWidth', () => {
  it('applies custom wideWidth px while preserving comfortable, default wide 60rem, and full', () => {
    const comfortable = nativeChatAppearanceStyle({
      nativeChatAppearance: { width: 'comfortable' }
    })
    expect(comfortable['--chat-content-max-width']).toBe('46rem')

    const defaultWide = nativeChatAppearanceStyle({ nativeChatAppearance: { width: 'wide' } })
    expect(defaultWide['--chat-content-max-width']).toBe('60rem')

    const customWide = nativeChatAppearanceStyle(
      { nativeChatAppearance: { width: 'wide', wideWidth: 1280 } },
      1400
    )
    expect(customWide['--chat-content-max-width']).toBe('1280px')
    expect(customWide['--chat-estimated-chars-per-line']).toBeGreaterThan(
      defaultWide['--chat-estimated-chars-per-line']
    )

    const narrowPaneCustomWide = nativeChatAppearanceStyle(
      { nativeChatAppearance: { width: 'wide', wideWidth: 1280 } },
      520
    )
    expect(narrowPaneCustomWide['--chat-estimated-chars-per-line']).toBeLessThan(
      customWide['--chat-estimated-chars-per-line']
    )

    const full = nativeChatAppearanceStyle({ nativeChatAppearance: { width: 'full' } })
    expect(full['--chat-content-max-width']).toBe('100%')
  })
})

describe('chat.widen and chat.narrow keybinding invariants', () => {
  it('have no default conflicts on macOS, Linux, or Windows including main-process interception', () => {
    for (const platform of ['darwin', 'linux', 'win32'] as const) {
      expect(
        findKeybindingConflicts(
          platform,
          {},
          {
            relevantActionIds: ['chat.widen', 'chat.narrow'],
            includeMainProcessInterception: true
          }
        )
      ).toEqual([])
    }
  })

  it('match Ctrl+Shift+. and Ctrl+Shift+, across shifted and unshifted keys on all platforms', () => {
    for (const platform of ['darwin', 'linux', 'win32'] as const) {
      expect(
        chatWidthDirectionForEvent(
          { key: '>', code: 'Period', ctrlKey: true, shiftKey: true },
          platform
        )
      ).toBe('widen')
      expect(
        chatWidthDirectionForEvent(
          { key: '.', code: 'Period', ctrlKey: true, shiftKey: true },
          platform
        )
      ).toBe('widen')
      expect(
        chatWidthDirectionForEvent(
          { key: '<', code: 'Comma', ctrlKey: true, shiftKey: true },
          platform
        )
      ).toBe('narrow')
      expect(
        chatWidthDirectionForEvent(
          { key: ',', code: 'Comma', ctrlKey: true, shiftKey: true },
          platform
        )
      ).toBe('narrow')
      expect(
        chatWidthDirectionForEvent(
          { key: '>', code: 'Period', metaKey: true, shiftKey: true },
          platform
        )
      ).toBeNull()
    }
  })

  it('honors user rebindings and explicit unbinding', () => {
    expect(
      keybindingMatchesAction(
        'chat.widen',
        { key: ']', code: 'BracketRight', ctrlKey: true, shiftKey: true },
        'darwin',
        { 'chat.widen': ['Ctrl+Shift+BracketRight'] }
      )
    ).toBe(true)
    expect(
      chatWidthDirectionForEvent(
        { key: '>', code: 'Period', ctrlKey: true, shiftKey: true },
        'linux',
        { 'chat.widen': [] }
      )
    ).toBeNull()
  })
})
