import { useMemo } from 'react'
import type { ModSiteStore } from '../../mod-site-store'
import { modThemeHash, useModThemePart } from '../use-native-chat-mod-theme'
import { readModSound, type ModSound } from './mod-sound-spec'

/** The sound of the theme a mod gave this chat. */
export function useModSound(store: ModSiteStore | null): ModSound | null {
  const theme = useModThemePart(store, 'theme')?.props
  const sound = useModThemePart(store, modThemeHash(theme, 'sound'))?.props.sound
  return useMemo(() => readModSound(sound), [sound])
}
