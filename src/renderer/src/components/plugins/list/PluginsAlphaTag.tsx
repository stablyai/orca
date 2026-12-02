import { useTranslate } from '@/i18n/use-translate'

/** Non-interactive Alpha tag on the Plugins overview heading; full notice sits in aria-label and title. */
export function PluginsAlphaTag(): React.JSX.Element {
  const t = useTranslate()
  const notice = t(
    'auto.components.settings.PluginsAlphaNotice.body',
    'The plugin interface may change. Expect nuances.'
  )
  return (
    <span
      data-plugins-alpha-tag=""
      aria-label={notice}
      title={notice}
      className="inline-flex h-5 shrink-0 items-center whitespace-nowrap rounded-full border border-status-warning-border px-[7px] text-2xs font-semibold leading-none text-status-warning-text"
    >
      <span aria-hidden="true">
        {t('auto.components.settings.PluginsSettingsSection.alpha', 'Alpha')}
      </span>
      <span className="sr-only">{notice}</span>
    </span>
  )
}
