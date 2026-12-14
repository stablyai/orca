import { useTranslate } from '@/i18n/use-translate'
import { formatWindowLabel } from '../../status-bar/usage/rate-limit-window-localized-label'

/** Names Claude and Codex usage windows once, above account rows whose cells skip their labels. */
export function AccountUsageColumns(): React.JSX.Element {
  const t = useTranslate()
  return (
    <div aria-hidden="true" className="@container">
      <div className="flex justify-end gap-3 pr-24 pb-1 text-xs text-muted-foreground @max-[460px]:hidden">
        <span className="w-24">{t('auto.components.status.bar.tooltip.252c096536', 'Weekly')}</span>
        <span className="w-24">{formatWindowLabel(300)}</span>
      </div>
    </div>
  )
}
