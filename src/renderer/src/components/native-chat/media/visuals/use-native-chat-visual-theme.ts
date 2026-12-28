import { useEffect, useState, type RefObject } from 'react'
import { probeComputedColor } from '../../../../../../shared/color/browser-color-probe'
import { parseTerminalColor } from '../../../../../../shared/terminal-themes/terminal-title-contrast'
import { VISUAL_CONTRAST_COLORS } from '../../../../../../shared/native-chat/visuals/native-chat-visual-theme'
import {
  NATIVE_CHAT_VISUAL_THEME_TOKENS,
  type NativeChatVisualTheme
} from '../../../../../../shared/native-chat/visuals/native-chat-visual-shell'

// Visuals inherit the chat’s appearance scope, which can differ from the app root.
const SCOPED_SOURCES: Partial<Record<string, readonly string[]>> = {
  '--background': ['--chat-canvas', '--background'],
  '--foreground': ['--chat-foreground', '--foreground'],
  '--font-mono': ['--chat-code-font-family', '--font-mono']
}

/** The resolved theme at `element`, read from computed styles in its own appearance scope. */
export function readNativeChatVisualTheme(element: Element | null): NativeChatVisualTheme {
  const source = element ?? document.documentElement
  const styles = getComputedStyle(source)
  const colorScheme = resolvedColorScheme(element)
  const tokens: Record<string, string> = {}
  for (const token of NATIVE_CHAT_VISUAL_THEME_TOKENS) {
    if (token === '--font-sans') {
      tokens[token] = styles.fontFamily
      continue
    }
    for (const name of SCOPED_SOURCES[token] ?? [token]) {
      const value = styles.getPropertyValue(name).trim()
      if (value.length > 0) {
        // Resolve relative chat colors and OKLCH before a file guest's theme crosses into main.
        const color =
          colorScheme === 'dark' && VISUAL_CONTRAST_COLORS.has(token) && !parseTerminalColor(value)
            ? probeComputedColor(value)
            : null
        tokens[token] = color ? `rgba(${color.join(',')})` : value
        break
      }
    }
  }
  return { colorScheme, tokens }
}

/** A chat can pin its own scheme apart from the app's (see the `dark` variant in main.css). */
function resolvedColorScheme(element: Element | null): 'light' | 'dark' {
  const pinned = element
    ?.closest('[data-native-chat-scheme]')
    ?.getAttribute('data-native-chat-scheme')
  if (pinned === 'light' || pinned === 'dark') {
    return pinned
  }
  return document.documentElement.classList.contains('dark') ? 'dark' : 'light'
}

function themeSnapshot(theme: NativeChatVisualTheme): string {
  return JSON.stringify(theme)
}

/** Calls `changed` when an attribute that can restyle the chat around `element` is set. */
export function observeChatAppearance(element: Element | null, changed: () => void): () => void {
  const observer = new MutationObserver(changed)
  const watched = new Set<Element>([document.documentElement])
  for (const selector of ['.native-chat-appearance', '[data-native-chat-scheme]']) {
    const scope = element?.closest(selector)
    if (scope) {
      watched.add(scope)
    }
  }
  for (const scope of watched) {
    observer.observe(scope, {
      attributes: true,
      attributeFilter: ['class', 'style', 'data-native-chat-scheme']
    })
  }
  return () => observer.disconnect()
}

/** Track resolved chat/app theme values; unrelated style mutations must not produce new themes. */
export function useNativeChatVisualTheme(
  elementRef: RefObject<Element | null>
): NativeChatVisualTheme {
  const [theme, setTheme] = useState<NativeChatVisualTheme>(() =>
    readNativeChatVisualTheme(elementRef.current)
  )
  useEffect(() => {
    let snapshot = ''
    const refresh = (): void => {
      const next = readNativeChatVisualTheme(elementRef.current)
      const nextSnapshot = themeSnapshot(next)
      if (nextSnapshot !== snapshot) {
        snapshot = nextSnapshot
        setTheme(next)
      }
    }
    refresh()
    return observeChatAppearance(elementRef.current, refresh)
  }, [elementRef])
  return theme
}
