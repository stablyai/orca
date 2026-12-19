import { useCallback, useEffect, useId, useMemo, useSyncExternalStore } from 'react'
import {
  normalizeSyntaxColorScheme,
  useSyntaxColorScheme
} from '@/lib/syntax-highlighting/syntax-color-scheme'
import type { NativeChatAppearanceStyle } from '../../appearance/native-chat-appearance-style'
import type { ModSiteAnswer, ModSiteStore } from '../mod-site-store'
import { readModThemeLook, type ModThemeLook } from './mod-theme-look'

const NO_PROPS = {}
const nothing = (): (() => void) => () => {}

/** One part of the chat's theme (`theme`, `backdrop`, `style:<hash>`, `sound:<hash>`). */
export function useModThemePart(
  store: ModSiteStore | null,
  instanceId: string | null
): ModSiteAnswer | null {
  const reads = store !== null && instanceId !== null
  const subscribe = useCallback(
    (listener: () => void) =>
      reads ? store.subscribe({ component: 'Theme', instanceId }, listener) : nothing(),
    [instanceId, reads, store]
  )
  const answer = useSyncExternalStore(subscribe, () =>
    reads ? store.answerOf({ component: 'Theme', instanceId }) : null
  )
  useEffect(() => {
    if (reads) {
      store.request({ component: 'Theme', instanceId, props: NO_PROPS, columns: 100, rows: 24 })
    }
  }, [instanceId, reads, store])
  return answer
}

export function modThemeHash(
  theme: Record<string, unknown> | undefined,
  part: string
): string | null {
  const hash = theme?.[`${part}Hash`]
  return typeof hash === 'string' && hash ? `${part}:${hash}` : null
}

export type NativeChatModTheme = ModThemeLook & { scope: string }

/** The theme a mod gave this chat (`$.theme.set`), which colors this chat alone. */
export function useNativeChatModTheme(
  store: ModSiteStore | null,
  appearance: NativeChatAppearanceStyle
): NativeChatModTheme | null {
  const theme = useModThemePart(store, 'theme')?.props
  // Claude Code names a moving scene here and not in the theme itself.
  const drawnScene = useModThemePart(store, theme ? 'backdrop' : null)?.props
  const scene = typeof drawnScene?.scene === 'string' ? drawnScene : null
  const style = useModThemePart(store, modThemeHash(theme, 'style'))?.props.style
  const documentMode = useSyntaxColorScheme()
  const appMode = normalizeSyntaxColorScheme(appearance.colorScheme) ?? documentMode
  const id = useId()
  return useMemo(() => {
    if (!theme) {
      return null
    }
    const scope = `[data-native-chat-mod-theme=${JSON.stringify(id)}]`
    const look = readModThemeLook(theme, { scene, style }, { appearance, appMode, scope })
    return look && { ...look, scope: id }
  }, [appMode, appearance, id, scene, style, theme])
}
