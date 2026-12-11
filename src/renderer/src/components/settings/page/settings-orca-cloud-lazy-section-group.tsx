import { lazyWithPreload } from '@/app-shell/startup/lazy-with-retry'
import type { Translate } from '@/i18n/use-translate'
import type { SettingsRenderContext } from './settings-render-context'

/** Settings › Orca Cloud panes (cloud-billing redirects to orca-account before it gets here). */
export function isOrcaCloudSettingsSection(sectionId: string): boolean {
  return sectionId.startsWith('cloud-')
}

export const LazyOrcaCloudSettingsGroup = lazyWithPreload(() =>
  import('./settings-orca-cloud-section-renderers').then((m) => ({
    default: function OrcaCloudSettingsGroup({
      context,
      t
    }: {
      context: SettingsRenderContext
      t: Translate
    }) {
      return <>{m.renderOrcaCloudSettingsSections(context, t)}</>
    }
  }))
)
