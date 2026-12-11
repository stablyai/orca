import { useEffect } from 'react'
import type { PluginLanguagePackRegistration } from '../../../shared/plugins/artifacts/plugin-language-pack-artifact'
import { usePluginLanguagePacks } from '../store/plugins/localization/plugin-language-packs'
import { setRendererPluginLanguagePacks } from './i18n'

/**
 * Syncs installed plugin language packs into i18n only when the user selects a plugin language,
 * keeping plugin-language-pack validation and protected-copy-keys.json off the default boot path.
 */
export function PluginLanguagePackSync({
  uiLanguage,
  onActivePackChange
}: {
  uiLanguage: `plugin:${string}`
  onActivePackChange: (pack: PluginLanguagePackRegistration | undefined) => void
}): null {
  const packs = usePluginLanguagePacks()
  const activePack = packs.find((pack) => pack.id === uiLanguage)

  useEffect(() => {
    setRendererPluginLanguagePacks(packs)
    onActivePackChange(activePack)
  }, [packs, activePack, onActivePackChange])

  return null
}
