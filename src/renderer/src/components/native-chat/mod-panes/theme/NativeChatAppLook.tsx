import { createContext, useContext, useMemo, type CSSProperties, type ReactNode } from 'react'
import { useSyntaxColorScheme } from '@/lib/syntax-highlighting/syntax-color-scheme'
import type { NativeChatModTheme } from './use-native-chat-mod-theme'

export const NativeChatModThemeContext = createContext<NativeChatModTheme | null>(null)

/** Keeps Orca's own colors on what a theme must not dress: permission prompts and questions. */
export function NativeChatAppLook({ children }: { children: ReactNode }): ReactNode {
  const theme = useContext(NativeChatModThemeContext)
  return theme && theme.painted.length > 0 ? <AppLook theme={theme}>{children}</AppLook> : children
}

type AppLookStyle = CSSProperties & Record<`--${string}`, unknown>

/** Reads the sheet as it stands in `_documentMode`, so a change of mode needs a new read. */
function appLookStyle(
  theme: NativeChatModTheme,
  _documentMode: ReturnType<typeof useSyntaxColorScheme>
): AppLookStyle {
  const app = getComputedStyle(document.documentElement)
  const own = new Map<string, unknown>(Object.entries(theme.plain))
  return {
    ...Object.fromEntries(
      theme.painted.map((name) => [
        name,
        own.get(name) ??
          // Derived chat tokens are worked out again here, from the app's sources.
          (app.getPropertyValue(name).trim() || 'initial')
      ])
    ),
    // The card keeps its look; the strip around it stays the theme's.
    '--chat-pane': 'transparent',
    color: 'var(--foreground)'
  }
}

function AppLook({
  theme,
  children
}: {
  theme: NativeChatModTheme
  children: ReactNode
}): React.JSX.Element {
  // Read again when the app's own colors change under an open prompt.
  const documentMode = useSyntaxColorScheme()
  const style = useMemo(() => appLookStyle(theme, documentMode), [documentMode, theme])
  return (
    <div className="native-chat-appearance shrink-0" data-native-chat-app-look="" style={style}>
      {children}
    </div>
  )
}
