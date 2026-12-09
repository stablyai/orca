import { useMemo } from 'react'
import { useTranslate } from '../../../../i18n/use-translate'
import { getShortcutPlatform } from '@/lib/keyboard/shortcut-platform'
import { useNativeChatComposerSendShortcut } from './use-native-chat-composer-send-shortcut'
import { nativeChatComposerShortcutHint } from '../controls/native-chat-composer-empty-hint-copy'

export type NativeChatComposerEmptyHintLines = {
  prompt: string
  shortcutHint: string
}

/** The two lines an empty message box cycles through; null where another hint already owns the box. */
export function useNativeChatComposerEmptyHint(
  visible: boolean,
  prompt: string
): NativeChatComposerEmptyHintLines | null {
  const t = useTranslate()
  const sendShortcut = useNativeChatComposerSendShortcut()
  const shortcutHint = nativeChatComposerShortcutHint(sendShortcut, getShortcutPlatform(), t)
  return useMemo(() => (visible ? { prompt, shortcutHint } : null), [prompt, shortcutHint, visible])
}
