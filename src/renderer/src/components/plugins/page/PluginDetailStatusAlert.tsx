import { useTranslate } from '@/i18n/use-translate'
import { Button } from '../../ui/button'
import type { installedPluginControls } from '../list/PluginManagerRows'
import { pluginBlockCopy } from '../presentation/plugin-block-copy'
import type { usePluginPageModel } from '../state/use-plugin-page-model'
import { PluginDetailAlert as Alert } from './PluginDetailAlert'

/** The single most important thing wrong with the plugin on its page, if anything is. */
export function PluginDetailStatusAlert({
  model,
  controls,
  tooNew,
  orcaVersion
}: {
  model: ReturnType<typeof usePluginPageModel>
  controls: ReturnType<typeof installedPluginControls> | null
  /** The listed release needs a newer Orca than this one. */
  tooNew: boolean
  orcaVersion: string | null
}): React.JSX.Element | null {
  const t = useTranslate()
  const { entry, plugin, listing, stale } = model
  if (plugin?.blockedByKillList) {
    return (
      <Alert
        tone="destructive"
        title={t('auto.components.settings.PluginStatus.blocked', 'Blocked')}
        body={pluginBlockCopy(plugin.blockedByKillList, t, true)}
      />
    )
  }
  if (controls?.kind === 'error') {
    return (
      <Alert
        tone="destructive"
        title={t(
          'auto.components.settings.PluginDetailPage.stoppedTitle',
          'Stopped after an error'
        )}
        body={
          // Why: a content-only plugin has no code to crash; its files failed to load.
          plugin?.execution === 'data'
            ? t(
                'auto.components.settings.PluginDetailPage.stoppedDataBody',
                'Couldn’t load its files. Restart to try again.'
              )
            : t(
                'auto.components.settings.PluginDetailPage.stoppedBody',
                'It kept crashing. Restart to try again.'
              )
        }
      />
    )
  }
  if (controls?.kind === 'invalid') {
    return (
      <Alert
        tone="destructive"
        title={t(
          'auto.components.settings.PluginDetailPage.invalidTitle',
          'Orca can’t load this plugin'
        )}
        body={typeof controls.description === 'string' ? controls.description : ''}
      />
    )
  }
  if (plugin?.hooksSkipped) {
    return (
      <Alert
        tone="warning"
        title={t(
          'auto.components.settings.PluginDetailPage.hooksSkippedTitle',
          'Hooks skipped since Orca started: {{value0}}',
          { value0: plugin.hooksSkipped }
        )}
        body={t(
          'auto.components.settings.PluginDetailPage.hooksSkippedBody',
          'A hook failed or took too long, so Orca went on without it. The log has the details.'
        )}
      />
    )
  }
  if (!plugin && listing?.blockedByKillList) {
    return (
      <Alert
        tone="destructive"
        title={t('auto.components.settings.PluginStatus.blocked', 'Blocked')}
        body={pluginBlockCopy(listing.blockedByKillList, t)}
      />
    )
  }
  if (stale) {
    return (
      <Alert
        tone="info"
        title={t('auto.components.settings.PluginDetailPage.newerTitle', 'Newer version available')}
        body={
          model.rereadFailed
            ? t(
                'auto.components.settings.PluginMarketplaceBrowser.refreshFailed',
                "Couldn't refresh catalogs. Try again."
              )
            : t(
                'auto.components.settings.PluginDetailPage.newerBody',
                'The catalog changed while you were here.'
              )
        }
        action={
          <Button variant="outline" size="xs" disabled={model.rereading} onClick={model.showNewer}>
            {t('auto.components.settings.PluginDetailPage.showNewer', 'Show newer')}
          </Button>
        }
      />
    )
  }
  if (!plugin && tooNew) {
    return (
      <Alert
        tone="warning"
        title={t(
          'auto.components.settings.PluginDetailPage.needsOrcaTitle',
          'Needs Orca {{value0}} or later',
          {
            value0: entry.minimumOrca ?? ''
          }
        )}
        body={t(
          'auto.components.settings.PluginDetailPage.needsOrcaBody',
          'You have Orca {{value0}}.',
          {
            value0: orcaVersion ?? ''
          }
        )}
      />
    )
  }
  return null
}
