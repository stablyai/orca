// @vitest-environment happy-dom

import { act, cleanup, render } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { useAppStore } from '@/store/index'
import { BotItemPaneFrame } from './BotItemPane'
import { botItemFontSizeStyle } from './use-bot-item-font-size-style'
import type { BotItemWalkState } from './use-bot-item-walk'

const walkState: BotItemWalkState = {
  uid: 'item-1',
  place: null,
  pending: false,
  failed: false,
  canStep: () => false,
  open: () => {},
  step: () => {},
  retry: () => {},
  markGone: () => {},
  close: () => null
}

afterEach(() => {
  cleanup()
  useAppStore.setState(useAppStore.getInitialState(), true)
})

describe('botItemFontSizeStyle', () => {
  it('preserves default chat typography tokens at 13px without overriding --spacing', () => {
    const style = botItemFontSizeStyle({})
    expect(style['--chat-font-size']).toBe('13px')
    expect(style['--chat-ui-font-size']).toBe('14px')
    expect(style['--chat-code-font-size']).toBe('12px')
    expect(style['--chat-inline-code-ratio']).toBe(`${12 / 13}em`)
    expect(style['--text-sm']).toBe('13px')
    expect(style['--text-xs']).toBe(
      'min(var(--chat-font-size), calc(var(--chat-ui-font-size) * 12 / 14))'
    )
    expect(style['--text-2xs']).toBe(
      'min(var(--chat-font-size), calc(var(--chat-ui-font-size) * 11 / 14))'
    )
    expect(style['--text-3xs']).toBe('max(9px, calc(var(--chat-ui-font-size) * 10 / 14))')
    expect(style['--text-chat-code']).toBe('12px')
    expect(style['--bot-item-text-size']).toBe('var(--chat-font-size)')
    expect(style['--bot-item-text-leading']).toBe('calc(var(--bot-item-text-size) * 19 / 13)')
    expect(style['--bot-item-title-size']).toBe('calc(var(--bot-item-text-size) * 15 / 13)')
    expect(style['--bot-item-title-leading']).toBe('calc(var(--bot-item-title-size) * 21 / 15)')
    expect(style['--bot-item-meta-leading']).toBe('calc(var(--text-xs) * 1.5)')
    expect('--spacing' in style).toBe(false)
  })

  it('scales with custom chat fontSize and per-window nativeChatFontSize overrides', () => {
    const custom = botItemFontSizeStyle({
      nativeChatAppearance: { fontSize: 18, codeFontSize: 15 }
    })
    expect(custom['--chat-font-size']).toBe('18px')
    expect(custom['--chat-ui-font-size']).toBe('18px')
    expect(custom['--chat-code-font-size']).toBe('15px')
    expect(custom['--chat-inline-code-ratio']).toBe(`${15 / 18}em`)
    expect(custom['--text-sm']).toBe('18px')
    expect(custom['--text-chat-code']).toBe('15px')

    const perWindow = botItemFontSizeStyle({
      nativeChatAppearance: { fontSize: 18 },
      windowNativeChatFontSize: 20
    })
    expect(perWindow['--chat-font-size']).toBe('20px')
    expect(perWindow['--chat-ui-font-size']).toBe('20px')
    expect(perWindow['--text-sm']).toBe('20px')
  })

  it('clamps --chat-ui-font-size to 12–20 across extreme chat font sizes', () => {
    const smallest = botItemFontSizeStyle({ nativeChatAppearance: { fontSize: 12 } })
    expect(smallest['--chat-font-size']).toBe('12px')
    expect(smallest['--chat-ui-font-size']).toBe('12px')

    const largest = botItemFontSizeStyle({ nativeChatAppearance: { fontSize: 28 } })
    expect(largest['--chat-font-size']).toBe('28px')
    expect(largest['--chat-ui-font-size']).toBe('20px')
  })

  it('follows terminalFontSize when matchTerminalInterface is enabled', () => {
    const style = botItemFontSizeStyle({
      nativeChatAppearance: { matchTerminalInterface: true, fontSize: 22 },
      terminalFontSize: 16
    })
    expect(style['--chat-font-size']).toBe('16px')
    expect(style['--chat-ui-font-size']).toBe('16px')
    expect(style['--chat-code-font-size']).toBe('16px')
    expect(style['--chat-inline-code-ratio']).toBe('1em')
    expect(style['--text-sm']).toBe('16px')
    expect(style['--text-chat-code']).toBe('16px')
  })
})

describe('BotItemPaneFrame font size custom properties', () => {
  it('applies store chat font size tokens to [data-bot-item-pane] and reacts to updates', () => {
    const initialSettings = useAppStore.getState().settings
    useAppStore.setState({
      settings: {
        ...initialSettings,
        nativeChatAppearance: { fontSize: 17 }
      },
      nativeChatFontSize: null
    })

    const { container } = render(
      <BotItemPaneFrame walk={walkState} offline={false} onBack={() => {}}>
        {() => <div>Body</div>}
      </BotItemPaneFrame>
    )

    const pane = container.querySelector<HTMLElement>('[data-bot-item-pane]')
    expect(pane).not.toBeNull()
    expect(pane?.style.getPropertyValue('--chat-font-size')).toBe('17px')
    expect(pane?.style.getPropertyValue('--chat-ui-font-size')).toBe('17px')
    expect(pane?.style.getPropertyValue('--bot-item-text-size')).toBe('var(--chat-font-size)')

    act(() => {
      useAppStore.setState({
        settings: {
          ...useAppStore.getState().settings,
          nativeChatAppearance: { fontSize: 22 }
        }
      })
    })
    expect(pane?.style.getPropertyValue('--chat-font-size')).toBe('22px')
    expect(pane?.style.getPropertyValue('--chat-ui-font-size')).toBe('20px')

    act(() => {
      useAppStore.setState({ nativeChatFontSize: 19 })
    })
    expect(pane?.style.getPropertyValue('--chat-font-size')).toBe('19px')
    expect(pane?.style.getPropertyValue('--chat-ui-font-size')).toBe('19px')
  })
})
