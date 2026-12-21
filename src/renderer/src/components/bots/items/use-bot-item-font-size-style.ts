import { useMemo, type CSSProperties } from 'react'
import { useShallow } from '@/store/shallow'
import { useAppStoreFields } from '@/store/use-app-store-keys'
import {
  resolveNativeChatFontSizes,
  type NativeChatAppearanceSettings
} from '../../../../../shared/native-chat/settings/native-chat-appearance-settings'
import {
  nativeChatUiFontSize,
  withWindowNativeChatFontSize
} from '../../native-chat/appearance/native-chat-appearance-style'

export type BotItemFontSizeSettings = {
  readonly nativeChatAppearance?: NativeChatAppearanceSettings
  readonly windowNativeChatFontSize?: number | null
  readonly terminalFontSize?: number
}

export type BotItemFontSizeStyle = CSSProperties & Record<`--${string}`, string>

export function botItemFontSizeStyle(settings: BotItemFontSizeSettings): BotItemFontSizeStyle {
  const { fontSize, codeFontSize, matching } = resolveNativeChatFontSizes({
    nativeChatAppearance: withWindowNativeChatFontSize(
      settings.nativeChatAppearance,
      settings.windowNativeChatFontSize
    ),
    terminalFontSize: settings.terminalFontSize
  })
  const uiFontSize = matching
    ? Math.max(12, Math.min(20, fontSize))
    : nativeChatUiFontSize(fontSize)
  return {
    '--chat-font-size': `${fontSize}px`,
    '--chat-ui-font-size': `${uiFontSize}px`,
    '--chat-code-font-size': `${codeFontSize}px`,
    '--chat-inline-code-ratio': `${codeFontSize / fontSize}em`,
    '--text-sm': `${fontSize}px`,
    '--text-xs': 'min(var(--chat-font-size), calc(var(--chat-ui-font-size) * 12 / 14))',
    '--text-2xs': 'min(var(--chat-font-size), calc(var(--chat-ui-font-size) * 11 / 14))',
    '--text-3xs': 'max(9px, calc(var(--chat-ui-font-size) * 10 / 14))',
    '--text-chat-code': `${codeFontSize}px`,
    '--bot-item-text-size': 'var(--chat-font-size)',
    '--bot-item-text-leading': 'calc(var(--bot-item-text-size) * 19 / 13)',
    '--bot-item-title-size': 'calc(var(--bot-item-text-size) * 15 / 13)',
    '--bot-item-title-leading': 'calc(var(--bot-item-title-size) * 21 / 15)',
    '--bot-item-meta-leading': 'calc(var(--text-xs) * 1.5)'
  }
}

export function useBotItemFontSizeStyle(): BotItemFontSizeStyle {
  const { nativeChatAppearance, windowNativeChatFontSize, terminalFontSize } = useAppStoreFields(
    ['settings', 'nativeChatFontSize'],
    useShallow((state) => ({
      nativeChatAppearance: state.settings?.nativeChatAppearance,
      windowNativeChatFontSize: state.nativeChatFontSize,
      terminalFontSize: state.settings?.nativeChatAppearance?.matchTerminalInterface
        ? state.settings.terminalFontSize
        : undefined
    }))
  )
  return useMemo(
    () =>
      botItemFontSizeStyle({
        nativeChatAppearance,
        windowNativeChatFontSize,
        terminalFontSize
      }),
    [nativeChatAppearance, windowNativeChatFontSize, terminalFontSize]
  )
}
