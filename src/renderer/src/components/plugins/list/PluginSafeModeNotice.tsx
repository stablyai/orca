import { useTranslate } from '@/i18n/use-translate'
import { isPluginSafeMode } from '@/lib/plugins/plugin-safe-mode'
import { PluginWarningBanner } from '../review/PluginWarningBanner'

export function PluginSafeModeNotice(): React.JSX.Element | null {
  const t = useTranslate()
  if (!isPluginSafeMode()) {
    return null
  }
  return (
    <PluginWarningBanner
      label={t('plugins.safeMode.label', 'Safe mode')}
      body={t(
        'plugins.safeMode.body',
        'Plugins are off for this session. Your plugin settings are unchanged. Quit Orca and open it normally to turn plugins back on.'
      )}
    />
  )
}
