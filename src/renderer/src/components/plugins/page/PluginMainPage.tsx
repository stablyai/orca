import { X } from 'lucide-react'
import { useTranslate } from '@/i18n/use-translate'
import {
  useLeftNavigationPluginPanels,
  usePluginPanelsStore
} from '@/store/plugins/catalog/plugin-contribution-catalog'
import { usePluginViewCaptureStore } from '@/store/plugins/capture/plugin-view-capture'
import { useAppStore } from '@/store'
import { Button } from '@/components/ui/button'
import PluginPanel from '@/components/right-sidebar/plugin-panels/PluginPanel'

/** Host-owned chrome remains usable after the plugin's content is revoked. */
export function PluginMainPage({ tabKey }: { tabKey: `plugin:${string}` }): React.JSX.Element {
  const t = useTranslate()
  const panels = useLeftNavigationPluginPanels()
  const pluginSystemEnabled = useAppStore((state) => state.settings?.pluginSystemEnabled === true)
  const panel = pluginSystemEnabled
    ? panels.find((candidate) => candidate.tabKey === tabKey)
    : undefined
  // A page restored at startup waits for the plugin list: only a list that has loaded can say the panel is gone.
  const listPending = usePluginPanelsStore(
    (state) => state.fetchStatus === 'idle' || state.fetchStatus === 'loading'
  )
  // `orca plugin shot --width` sizes the page for one capture.
  const captureWidth = usePluginViewCaptureStore((state) => state.panelWidth)
  const closePage = useAppStore((state) => state.closePluginPage)
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <header className="flex shrink-0 items-center gap-3 border-b border-border px-4 py-3">
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          aria-label={t('auto.components.plugins.PluginMainPage.close', 'Close plugin page')}
          onClick={closePage}
        >
          <X />
        </Button>
        <div className="min-w-0">
          <h1 className="truncate text-sm font-semibold">
            {panel?.title ??
              t('auto.components.plugins.PluginMainPage.unavailableTitle', 'Plugin page')}
          </h1>
          {panel ? (
            <p className="truncate text-xs text-muted-foreground">{panel.pluginName}</p>
          ) : null}
        </div>
      </header>
      {panel ? (
        <div
          className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden"
          style={
            captureWidth === null ? undefined : { width: captureWidth, alignSelf: 'flex-start' }
          }
          // `orca plugin shot` captures exactly this rect.
          data-plugin-panel-surface={tabKey}
        >
          {/* Remount per panel so an old guest cannot post through the next panel's bridge. */}
          <PluginPanel key={tabKey} tabKey={tabKey} />
        </div>
      ) : pluginSystemEnabled && listPending ? (
        <div className="flex-1" aria-busy />
      ) : (
        <div className="flex flex-1 items-center justify-center p-6 text-sm text-muted-foreground">
          {t(
            'auto.components.right.sidebar.PluginPanel.unavailable',
            'This plugin panel is no longer available.'
          )}
        </div>
      )}
    </div>
  )
}
