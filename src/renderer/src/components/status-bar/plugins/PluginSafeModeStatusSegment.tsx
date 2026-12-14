import { ShieldOff } from 'lucide-react'
import { useTranslate } from '@/i18n/use-translate'
import { isPluginSafeMode } from '@/lib/plugins/plugin-safe-mode'
import { openPluginsSettings } from '@/components/settings/navigation/open-plugins-settings'

/** Persistent while Orca runs in safe mode; opens Plugins, where the full note sits. */
export function PluginSafeModeStatusSegment(): React.JSX.Element | null {
  const t = useTranslate()
  if (!isPluginSafeMode()) {
    return null
  }
  return (
    <button
      type="button"
      data-orca-plugin-safe-mode=""
      className="inline-flex cursor-pointer items-center gap-1 rounded px-1 py-0.5 text-2xs text-status-warning-text hover:bg-accent/70"
      onClick={openPluginsSettings}
    >
      <ShieldOff className="size-3" aria-hidden="true" />
      {t('statusBar.plugins.safeMode', 'Safe mode: plugins off')}
    </button>
  )
}
